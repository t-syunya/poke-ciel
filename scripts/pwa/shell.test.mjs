import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import config, { shellVersion } from "../../apps/web/vite.config.ts";

test("production builds reject development-only screens", () => {
  const moduleParsed = config.plugins[0].moduleParsed;
  const context = {
    error(message) {
      throw new Error(message);
    },
  };
  for (const path of [
    "demo.html",
    "src/demo/start.ts",
    "components.html",
    "src/components/start.tsx",
  ]) {
    assert.throws(
      () => moduleParsed.call(context, { id: `/apps/web/${path}` }),
      /開発専用の画面が本番ビルドから参照されています。/,
    );
  }
  for (const path of ["index.html", "src/main.tsx", "src/calculation.ts"])
    assert.doesNotThrow(() =>
      moduleParsed.call(context, { id: `/apps/web/${path}` }),
    );
});

test("unsuccessful cached public responses fall back once without repairing stored bytes", async () => {
  for (const status of [302, 404, 503]) {
    for (const online of [true, false]) {
      const requests = [];
      const w = worker("bundle-v1", undefined, new Map(), async (request) => {
        requests.push(request);
        if (!online) throw new Error("offline");
        // A network error response is returned as-is, without recursive retry.
        return new Response("network", { status: 502 });
      });
      let pending;
      w.handlers.install({
        waitUntil: (value) => {
          pending = value;
        },
      });
      await pending;
      const current = JSON.parse(w.source.match(/const CACHE=([^;]+);/)[1]);
      const previous = "poke-ciel-shell-previous";
      await (await w.caches.open("poke-ciel-pwa-state")).put(
        "/active-shell",
        new Response(JSON.stringify({ current, previous })),
      );
      const old = await w.caches.open(previous);
      await old.put("/assets/old.js", new Response("stored", { status }));
      for (const path of ["/", "/assets/main.js"])
        await (await w.caches.open(current)).put(
          path,
          new Response("stored", { status }),
        );
      for (const [path, mode] of [
        ["/battle?resume=1", "navigate"],
        ["/assets/main.js?version=1", "cors"],
        ["/assets/old.js", "cors"],
      ]) {
        const request = {
          url: `https://example.test${path}`,
          method: "GET",
          mode,
        };
        let response;
        w.handlers.fetch({
          request,
          respondWith: (value) => {
            response = value;
          },
        });
        if (online) {
          const result = await response;
          assert.equal(result.status, 502);
          assert.equal(await result.text(), "network");
        } else await assert.rejects(response, /offline/);
        assert.equal(requests.at(-1), request);
      }
      assert.equal(requests.length, 3);
      assert.deepEqual(w.deleted, []);
      for (const [name, paths] of [
        [current, ["/", "/assets/main.js"]],
        [previous, ["/assets/old.js"]],
      ])
        for (const path of paths) {
          const stored = await (await w.caches.open(name)).match(path);
          assert.equal(stored.status, status);
          assert.equal(await stored.text(), "stored");
        }
      assert.deepEqual(
        await (
          await (
            await w.caches.open("poke-ciel-pwa-state")
          ).match("/active-shell")
        ).json(),
        { current, previous },
      );
    }
  }
});

test("cache failures use network for public shell assets only", async () => {
  for (const failure of [
    "read-error",
    "missing-predecessor",
    "invalid-publication",
  ]) {
    const requests = [];
    const w = worker("bundle-v1", undefined, new Map(), async (request) => {
      requests.push(request.url);
      return new Response("network");
    });
    let pending;
    w.handlers.install({
      waitUntil: (value) => {
        pending = value;
      },
    });
    await pending;
    if (failure === "read-error") w.cacheReadError(true);
    else
      await (await w.caches.open("poke-ciel-pwa-state")).put(
        "/active-shell",
        new Response(
          failure === "invalid-publication"
            ? "invalid json"
            : JSON.stringify({
                current: "poke-ciel-shell-evicted",
                previous: null,
              }),
        ),
      );
    for (const [path, mode] of [
      ["/", "navigate"],
      ["/assets/main.js", "cors"],
      ["/assets/old-hash.js", "cors"],
      ["/api/me", "navigate"],
      ["/private.json", "cors"],
    ]) {
      let response;
      w.handlers.fetch({
        request: { url: `https://example.test${path}`, method: "GET", mode },
        respondWith: (value) => {
          response = value;
        },
      });
      if (path.startsWith("/api/") || path === "/private.json") {
        assert.equal(response, undefined);
      } else {
        const expected =
          failure === "read-error" || path.includes("old-hash")
            ? "network"
            : `cached:${path}`;
        assert.equal(await (await response).text(), expected);
      }
    }
    assert.equal(requests.length, failure === "read-error" ? 3 : 1);
  }
});

function worker(code = "bundle-v1", bundle, buckets = new Map(), network) {
  let source;
  config.plugins[0].generateBundle.call(
    {
      emitFile: (asset) => {
        source = asset.source;
      },
    },
    {},
    bundle ?? { "assets/main.js": { type: "chunk", code } },
  );
  const handlers = {};
  const deleted = [];
  let skipped = 0;
  let clientError = false;
  let activationError = false;
  let cacheReadError = false;
  const downloads = [];
  let windows = [{ id: "requesting-tab" }];
  let locks = {
    held: [
      {
        name: "poke-ciel-shell-execution",
        mode: "exclusive",
        clientId: "web-lock-owner",
      },
      {
        name: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
        mode: "exclusive",
        clientId: "web-lock-owner",
      },
    ],
  };
  const caches = {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const data = buckets.get(name);
      return {
        async put(path, response) {
          data.set(path, response);
        },
        async addAll(paths) {
          downloads.push(name);
          for (const path of paths)
            data.set(path, new Response(`cached:${path}`));
        },
        async match(path) {
          if (cacheReadError && name.startsWith("poke-ciel-shell-"))
            throw new Error("cache read failed");
          return data.get(path)?.clone();
        },
      };
    },
    async keys() {
      return [...buckets.keys()];
    },
    async delete(name) {
      deleted.push(name);
      return buckets.delete(name);
    },
  };
  runInNewContext(source, {
    URL,
    Response,
    caches,
    fetch:
      network ??
      (async () => {
        throw new Error("offline");
      }),
    self: {
      navigator: { locks: { query: async () => locks } },
      location: { origin: "https://example.test" },
      clients: {
        claim: async () => {},
        matchAll: async () => {
          if (clientError) throw new Error("client enumeration failed");
          return windows;
        },
      },
      skipWaiting() {
        if (activationError) throw new Error("activation failed");
        skipped++;
      },
      addEventListener(name, handler) {
        handlers[name] = handler;
      },
    },
  });
  return {
    handlers,
    caches,
    deleted,
    downloads,
    source,
    buckets,
    skipped: () => skipped,
    clientError: () => {
      clientError = true;
    },
    activationError: () => {
      activationError = true;
    },
    cacheReadError: (value) => {
      cacheReadError = value;
    },
    windows: (value) => {
      windows = value;
    },
    locks: (value) => {
      locks = value;
    },
  };
}

test("generated service worker caches only the public versioned shell and serves it offline", async () => {
  const w = worker();
  let installed;
  w.handlers.install({
    waitUntil: (promise) => {
      installed = promise;
    },
  });
  await installed;
  assert.equal(w.skipped(), 0);
  let response;
  w.handlers.fetch({
    request: { url: "https://example.test/", method: "GET", mode: "navigate" },
    respondWith: (promise) => {
      response = promise;
    },
  });
  assert.equal(await (await response).text(), "cached:/");
  for (const url of [
    "https://example.test/api",
    "https://example.test/api?offline=1",
    "https://example.test/api/me",
    "https://other.test/",
    "https://example.test/private.json",
  ]) {
    let intercepted = false;
    w.handlers.fetch({
      request: { url, method: "GET", mode: "cors" },
      respondWith: () => {
        intercepted = true;
      },
    });
    assert.equal(intercepted, false);
  }
  for (const path of ["/api", "/api?offline=1", "/api/", "/api/me"]) {
    let intercepted = false;
    w.handlers.fetch({
      request: {
        url: `https://example.test${path}`,
        method: "GET",
        mode: "navigate",
      },
      respondWith: () => {
        intercepted = true;
      },
    });
    assert.equal(intercepted, false);
  }
  w.handlers.message({ data: "other" });
  assert.equal(w.skipped(), 0);
  let activationRequest;
  const approve = () =>
    w.handlers.message({
      data: {
        type: "activate-approved",
        witness: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
      },
      source: { id: "requesting-tab", postMessage() {} },
      waitUntil: (promise) => {
        activationRequest = promise;
      },
    });
  w.handlers.message({
    data: {
      type: "activate-approved",
      witness: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
    },
  });
  assert.equal(w.skipped(), 0);
  for (const windows of [
    [],
    [{ id: "other-tab" }],
    [{ id: "requesting-tab" }, { id: "battle-tab" }],
  ]) {
    w.windows(windows);
    approve();
    await activationRequest;
    assert.equal(w.skipped(), 0);
  }
  w.windows([{ id: "requesting-tab" }]);
  approve();
  await activationRequest;
  assert.equal(w.skipped(), 1);
  await w.caches.open("poke-ciel-shell-obsolete");
  await w.caches.open("poke-ciel-shell-old");
  await w.caches.open("unrelated-cache");
  await (await w.caches.open("poke-ciel-pwa-state")).put(
    "/active-shell",
    new Response(
      JSON.stringify({ current: "poke-ciel-shell-old", previous: null }),
    ),
  );
  let activation;
  w.handlers.activate({
    waitUntil: (promise) => {
      activation = promise;
    },
  });
  await activation;
  assert.deepEqual(w.deleted, ["poke-ciel-shell-obsolete"]);
  assert.notEqual(w.source, worker("bundle-v2").source);
});

test("rollback reuses immutable published bytes and preserves the release being replaced", async () => {
  const activate = async (w) => {
    let pending;
    const waitUntil = (promise) => {
      pending = promise;
    };
    w.handlers.install({ waitUntil });
    await pending;
    w.handlers.activate({ waitUntil });
    await pending;
    return (
      await (await w.caches.open("poke-ciel-pwa-state")).match("/active-shell")
    ).json();
  };
  const first = worker("release-one");
  const one = await activate(first);
  // Distinguish the saved responses from any later network installation.
  const shell = await first.caches.open(one.current);
  await shell.put("/", new Response("original release one"));
  const second = worker("release-two", undefined, first.buckets);
  const two = await activate(second);
  const rollback = worker("release-one", undefined, first.buckets);
  assert.deepEqual(await activate(rollback), {
    current: one.current,
    previous: two.current,
  });
  assert.deepEqual(rollback.downloads, []);
  assert.equal(await (await shell.match("/")).text(), "original release one");
  assert.equal(first.buckets.has(two.current), true);
  // Installing the already active release also performs no network writes.
  const repeated = worker("release-one", undefined, first.buckets);
  assert.deepEqual(await activate(repeated), {
    current: one.current,
    previous: two.current,
  });
  assert.deepEqual(repeated.downloads, []);
});

test("incomplete published generations fail installation without rewriting either release", async () => {
  for (const generation of ["current", "previous"])
    for (const failure of [
      "missing-cache",
      "missing-asset",
      "bad-response",
      "read-error",
    ]) {
      const w = worker();
      let pending;
      const waitUntil = (promise) => {
        pending = promise;
      };
      w.handlers.install({ waitUntil });
      await pending;
      const current = JSON.parse(w.source.match(/const CACHE=([^;]+);/)[1]);
      const other = "poke-ciel-shell-other";
      await (await w.caches.open(other)).put(
        "/",
        new Response("other release"),
      );
      const publication =
        generation === "current"
          ? { current, previous: other }
          : { current: other, previous: current };
      const state = await w.caches.open("poke-ciel-pwa-state");
      await state.put(
        "/active-shell",
        new Response(JSON.stringify(publication)),
      );
      if (failure === "missing-cache") w.buckets.delete(current);
      if (failure === "missing-asset")
        w.buckets.get(current).delete("/assets/main.js");
      if (failure === "bad-response")
        w.buckets
          .get(current)
          .set("/assets/main.js", new Response("error", { status: 503 }));
      if (failure === "read-error") w.cacheReadError(true);
      const downloadCount = w.downloads.length;
      w.handlers.install({ waitUntil });
      await assert.rejects(pending, /shell|cache read failed/);
      assert.equal(w.downloads.length, downloadCount);
      assert.deepEqual(w.deleted, []);
      assert.deepEqual(
        await (await state.match("/active-shell")).json(),
        publication,
      );
      w.cacheReadError(false);
      assert.equal(
        await (await (await w.caches.open(other)).match("/")).text(),
        "other release",
      );
      if (failure === "missing-cache")
        assert.equal(w.buckets.has(current), false);
      if (failure === "missing-asset")
        assert.equal(w.buckets.get(current).has("/assets/main.js"), false);
      if (failure === "bad-response")
        assert.equal(w.buckets.get(current).get("/assets/main.js").status, 503);
    }
});

test("incomplete current shells preserve published lineage and old assets until repair", async () => {
  for (const failure of [
    "missing-cache",
    "missing-asset",
    "bad-response",
    "read-error",
  ]) {
    const w = worker();
    const old = "poke-ciel-shell-old";
    const older = "poke-ciel-shell-older";
    for (const name of [old, older])
      await (await w.caches.open(name)).put(
        "/assets/old.js",
        new Response(name),
      );
    const state = await w.caches.open("poke-ciel-pwa-state");
    const publication = { current: old, previous: older };
    await state.put("/active-shell", new Response(JSON.stringify(publication)));
    let pending;
    const waitUntil = (promise) => {
      pending = promise;
    };
    w.handlers.install({ waitUntil });
    await pending;
    const current = JSON.parse(w.source.match(/const CACHE=([^;]+);/)[1]);
    if (failure === "missing-cache") w.buckets.delete(current);
    if (failure === "missing-asset")
      w.buckets.get(current).delete("/assets/main.js");
    if (failure === "bad-response")
      w.buckets
        .get(current)
        .set("/assets/main.js", new Response("error", { status: 503 }));
    if (failure === "read-error") w.cacheReadError(true);
    w.handlers.activate({ waitUntil });
    await assert.rejects(pending, /shell|cache read failed/);
    assert.deepEqual(w.deleted, []);
    assert.deepEqual(
      await (await state.match("/active-shell")).json(),
      publication,
    );
    w.cacheReadError(false);
    for (const name of [old, older])
      assert.equal(
        await (
          await (await w.caches.open(name)).match("/assets/old.js")
        ).text(),
        name,
      );
    // A storage repair and explicit retry can complete the same release.
    w.handlers.install({ waitUntil });
    await pending;
    w.handlers.activate({ waitUntil });
    await pending;
    assert.deepEqual(await (await state.match("/active-shell")).json(), {
      current,
      previous: old,
    });
    assert.deepEqual(w.deleted, [older]);
  }
});

test("activation refusal and failures are reported only to the requesting tab and can be retried", async () => {
  const w = worker();
  const messages = [];
  const approve = async (target = w) => {
    let pending;
    target.handlers.message({
      data: {
        type: "activate-approved",
        witness: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
      },
      source: {
        id: "requesting-tab",
        postMessage: (message) => messages.push(message.type),
      },
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    await pending;
  };
  w.windows([{ id: "requesting-tab" }, { id: "battle-tab" }]);
  await approve();
  assert.deepEqual(messages, ["activation-blocked"]);
  assert.equal(w.skipped(), 0);
  w.windows([{ id: "requesting-tab" }]);
  await approve();
  assert.equal(w.skipped(), 1);
  assert.deepEqual(messages, ["activation-blocked"]);
  for (const failure of ["clientError", "activationError"]) {
    const broken = worker();
    broken[failure]();
    await approve(broken);
    assert.equal(broken.skipped(), 0);
  }
  assert.deepEqual(messages, [
    "activation-blocked",
    "activation-failed",
    "activation-failed",
  ]);
});

test("activation requires the requesting window's exclusive execution lock", async () => {
  const w = worker();
  const messages = [];
  for (const held of [
    [],
    [
      {
        name: "poke-ciel-shell-execution",
        mode: "shared",
        clientId: "requesting-tab",
      },
    ],
    [
      {
        name: "poke-ciel-shell-execution",
        mode: "exclusive",
        clientId: "other-tab",
      },
    ],
    [{ name: "other-lock", mode: "exclusive", clientId: "requesting-tab" }],
  ]) {
    w.locks({
      held: [
        ...held,
        {
          name: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
          mode: "exclusive",
          clientId: "requesting-tab",
        },
      ],
    });
    let pending;
    w.handlers.message({
      data: {
        type: "activate-approved",
        witness: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
      },
      source: {
        id: "requesting-tab",
        postMessage: (message) => messages.push(message.type),
      },
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    await pending;
    assert.equal(w.skipped(), 0);
  }
  assert.deepEqual(messages, Array(4).fill("activation-blocked"));
  for (const snapshot of [undefined, null, {}]) {
    w.locks(snapshot);
    let pending;
    w.handlers.message({
      data: {
        type: "activate-approved",
        witness: "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc",
      },
      source: {
        id: "requesting-tab",
        postMessage: (message) => messages.push(message.type),
      },
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    await pending;
    assert.equal(w.skipped(), 0);
  }
  assert.deepEqual(messages, Array(7).fill("activation-blocked"));
});

test("shell version includes paths and byte boundaries independent of bundle order", () => {
  const version = (bundle) =>
    worker("unused", bundle).source.match(/const CACHE=([^;]+);/)[1];
  const chunk = (code) => ({ type: "chunk", code });
  const first = { "assets/a.js": chunk("ab"), "assets/b.js": chunk("c") };
  assert.equal(
    version(first),
    version({ "assets/b.js": chunk("c"), "assets/a.js": chunk("ab") }),
  );
  assert.notEqual(
    version(first),
    version({ "assets/renamed.js": chunk("ab"), "assets/b.js": chunk("c") }),
  );
  assert.notEqual(
    version(first),
    version({ "assets/a.js": chunk("a"), "assets/b.js": chunk("bc") }),
  );
  assert.notEqual(
    version({ "assets/a.js": chunk("same") }),
    version({ "assets/a.js": { type: "asset", source: "same" } }),
  );
});

test("generated cache identity covers worker policy without a hash cycle", () => {
  const code = "unchanged application";
  const source = worker(code).source;
  const cache = JSON.parse(source.match(/const CACHE=([^;]+);/)[1]);
  const policy = source.replace(
    /const CACHE=[^;]+;/,
    "const CACHE=__SHELL_CACHE__;",
  );
  const entries = [
    ...[
      "./index.html",
      "./public/manifest.webmanifest",
      "./public/icon.svg",
    ].map((path) => [
      path,
      "public",
      readFileSync(new URL(`../../apps/web/${path}`, import.meta.url)),
    ]),
    ["assets/main.js", "chunk", code],
    ["sw.js", "worker", policy],
  ];
  assert.equal(cache, `poke-ciel-shell-${shellVersion(entries)}`);
  assert.notEqual(
    cache,
    `poke-ciel-shell-${shellVersion([
      ...entries.slice(0, -1),
      [
        "sw.js",
        "worker",
        policy.replace("clients.length===1", "clients.length===0"),
      ],
    ])}`,
  );
  assert.equal(source.includes("__SHELL_CACHE__"), false);
  assert.equal(worker(code).source, source);
});

test("public shell files have independent byte boundaries and stable ordering", () => {
  const entries = [
    ["./index.html", "public", "ab"],
    ["./public/manifest.webmanifest", "public", "c"],
    ["./public/icon.svg", "public", new Uint8Array([0, 255])],
  ];
  const original = shellVersion(entries);
  assert.equal(original, shellVersion([...entries].reverse()));
  assert.notEqual(
    original,
    shellVersion([
      ["./index.html", "public", "a"],
      ["./public/manifest.webmanifest", "public", "bc"],
      entries[2],
    ]),
  );
  assert.notEqual(
    original,
    shellVersion([
      entries[0],
      entries[1],
      [entries[2][0], "public", "\u0000�"],
    ]),
  );
  assert.notEqual(
    original,
    shellVersion([
      entries[0],
      entries[1],
      ["./other.svg", "public", entries[2][2]],
    ]),
  );
  assert.equal(entries[0][0], "./index.html");
});

test("activation retains one predecessor without reviving old shells or private data", async () => {
  const w = worker();
  const obsolete = await w.caches.open("poke-ciel-shell-obsolete");
  await obsolete.put("/assets/obsolete.js", new Response("obsolete"));
  const old = await w.caches.open("poke-ciel-shell-old");
  await old.put("/assets/old-hash.js", new Response("old chunk"));
  await old.put("/", new Response("old shell"));
  await old.put("/private.json", new Response("private"));
  await (await w.caches.open("poke-ciel-pwa-state")).put(
    "/active-shell",
    new Response(
      JSON.stringify({ current: "poke-ciel-shell-old", previous: null }),
    ),
  );
  let pending;
  const waitUntil = (promise) => {
    pending = promise;
  };
  w.handlers.install({ waitUntil });
  await pending;
  w.handlers.activate({ waitUntil });
  await pending;
  assert.deepEqual(w.deleted, ["poke-ciel-shell-obsolete"]);
  const fetchPath = (path, mode = "cors") => {
    let response;
    w.handlers.fetch({
      request: { url: `https://example.test${path}`, method: "GET", mode },
      respondWith: (promise) => {
        response = promise;
      },
    });
    return response;
  };
  assert.equal(
    await (await fetchPath("/assets/old-hash.js")).text(),
    "old chunk",
  );
  assert.equal(
    await (await fetchPath("/assets/main.js")).text(),
    "cached:/assets/main.js",
  );
  assert.equal(await (await fetchPath("/", "navigate")).text(), "cached:/");
  assert.equal(
    await (await fetchPath("/assets/old-hash.js", "navigate")).text(),
    "cached:/",
  );
  assert.equal(fetchPath("/private.json"), undefined);
  assert.equal(fetchPath("/api/assets/old-hash.js"), undefined);
  await assert.rejects(fetchPath("/assets/missing.js"), /offline/);
  await assert.rejects(fetchPath("/assets/obsolete.js"), /offline/);
});

test("activated lineage retains the predecessor despite interrupted newer installs", async () => {
  const w = worker();
  const activeName = "poke-ciel-shell-active";
  const interruptedName = "poke-ciel-shell-interrupted";
  const active = await w.caches.open(activeName);
  await active.put("/assets/active.js", new Response("active chunk"));
  const state = await w.caches.open("poke-ciel-pwa-state");
  await state.put(
    "/active-shell",
    new Response(JSON.stringify({ current: activeName, previous: null })),
  );
  await w.caches.open(interruptedName);
  let pending;
  const waitUntil = (promise) => {
    pending = promise;
  };
  w.handlers.install({ waitUntil });
  await pending;
  w.handlers.activate({ waitUntil });
  await pending;
  assert.deepEqual(w.deleted, [interruptedName]);
  const published = await (await state.match("/active-shell")).json();
  assert.equal(published.previous, activeName);
  assert.notEqual(published.current, activeName);
  // A repeated activation must not select its own cache as the predecessor.
  w.handlers.activate({ waitUntil });
  await pending;
  assert.deepEqual(
    await (await state.match("/active-shell")).json(),
    published,
  );
  let response;
  w.handlers.fetch({
    request: {
      url: "https://example.test/assets/active.js",
      method: "GET",
      mode: "cors",
    },
    respondWith: (promise) => {
      response = promise;
    },
  });
  assert.equal(await (await response).text(), "active chunk");
});

test("invalid or missing recorded predecessors stop activation before deletion", async () => {
  for (const publication of [
    { current: "private-cache", previous: null },
    { current: "poke-ciel-shell-old", previous: "poke-ciel-shell-old" },
    { current: "poke-ciel-shell-missing", previous: null },
    { current: "poke-ciel-shell-old" },
  ]) {
    const w = worker();
    await w.caches.open("poke-ciel-shell-old");
    await w.caches.open("poke-ciel-shell-interrupted");
    const state = await w.caches.open("poke-ciel-pwa-state");
    let pending;
    const waitUntil = (promise) => {
      pending = promise;
    };
    w.handlers.install({ waitUntil });
    await pending;
    await state.put("/active-shell", new Response(JSON.stringify(publication)));
    w.handlers.activate({ waitUntil });
    await assert.rejects(pending, /shell/);
    assert.deepEqual(w.deleted, []);
    assert.deepEqual(
      await (await state.match("/active-shell")).json(),
      publication,
    );
  }
});

test("successive releases retain only the preceding activation and ignore failed installs", async () => {
  const first = worker("release-one");
  const activate = async (w) => {
    let pending;
    const waitUntil = (promise) => {
      pending = promise;
    };
    w.handlers.install({ waitUntil });
    await pending;
    w.handlers.activate({ waitUntil });
    await pending;
    const state = await w.caches.open("poke-ciel-pwa-state");
    return (await state.match("/active-shell")).json();
  };
  const one = await activate(first);
  assert.equal(one.previous, null);
  const second = worker("release-two", undefined, first.buckets);
  const two = await activate(second);
  assert.equal(two.previous, one.current);
  await second.caches.open("poke-ciel-shell-interrupted");
  const third = worker("release-three", undefined, first.buckets);
  const three = await activate(third);
  assert.equal(three.previous, two.current);
  assert.notEqual(three.current, two.current);
  assert.deepEqual(
    new Set(await third.caches.keys()),
    new Set([three.current, two.current, "poke-ciel-pwa-state"]),
  );
});

test("legacy bootstrap refuses ambiguous caches without guessing the active release", async () => {
  for (const names of [
    ["poke-ciel-shell-active", "poke-ciel-shell-interrupted"],
    ["poke-ciel-shell-interrupted", "poke-ciel-shell-active"],
    ["poke-ciel-shell-active"],
  ]) {
    const w = worker();
    for (const name of names)
      await (await w.caches.open(name)).put(
        "/assets/legacy.js",
        new Response(name),
      );
    let pending;
    const waitUntil = (promise) => {
      pending = promise;
    };
    w.handlers.install({ waitUntil });
    await pending;
    w.handlers.activate({ waitUntil });
    if (names.length > 1) {
      await assert.rejects(pending, /ambiguous previous shell/);
      assert.equal(
        await (await w.caches.open("poke-ciel-pwa-state")).match(
          "/active-shell",
        ),
        undefined,
      );
    } else {
      await pending;
      const state = await w.caches.open("poke-ciel-pwa-state");
      assert.equal(
        (await (await state.match("/active-shell")).json()).previous,
        names[0],
      );
    }
    assert.deepEqual(w.deleted, []);
    for (const name of names)
      assert.equal(
        await (
          await (await w.caches.open(name)).match("/assets/legacy.js")
        ).text(),
        name,
      );
  }
});

test("activation rejects absent, stale, malformed and differently owned witnesses", async () => {
  const name = "poke-ciel-shell-owner-12345678-1234-1234-1234-123456789abc";
  for (const witness of [
    undefined,
    null,
    "",
    "poke-ciel-shell-execution",
    name,
  ]) {
    const w = worker();
    if (witness === name)
      w.locks({
        held: [
          { name, mode: "exclusive", clientId: "another-owner" },
          {
            name: "poke-ciel-shell-execution",
            mode: "exclusive",
            clientId: "web-lock-owner",
          },
        ],
      });
    let pending;
    const messages = [];
    w.handlers.message({
      data: { type: "activate-approved", witness },
      source: {
        id: "requesting-tab",
        postMessage: (message) => messages.push(message.type),
      },
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    await pending;
    assert.equal(w.skipped(), 0);
    assert.deepEqual(messages, ["activation-blocked"]);
  }
});
