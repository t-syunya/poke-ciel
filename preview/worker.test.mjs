import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./worker.mjs";

test("only an unexpired Access token for the configured owner reaches the app", async ({
  mock,
}) => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const key = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const env = {
    ORIGIN: "https://preview.example.test",
    ACCESS_AUDIENCE: "trial",
    ACCESS_ISSUER: "https://example.cloudflareaccess.com",
    ACCESS_OWNER: "owner@example.test",
    ASSETS: { fetch: () => new Response("asset") },
  };
  mock.method(globalThis, "fetch", async () =>
    Response.json({ keys: [{ ...key, kid: "test", alg: "RS256" }] }),
  );
  const send = async (claims, path = "/") => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", kid: "test" }),
    ).toString("base64url");
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const input = `${header}.${body}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(input),
    );
    return worker.fetch(
      new Request(new URL(path, "https://preview.example.test"), {
        headers: {
          "Cf-Access-Jwt-Assertion": `${input}.${Buffer.from(signature).toString("base64url")}`,
        },
      }),
      env,
    );
  };
  const claims = {
    iss: env.ACCESS_ISSUER,
    aud: [env.ACCESS_AUDIENCE],
    email: env.ACCESS_OWNER,
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  assert.equal((await send(claims)).status, 200);
  const lists = ["/api/resources?kind=box", "/api/resources/trash"];
  for (const path of lists) {
    const response = await send(claims, path);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal((await response.json()).code, "unavailable");
    assert.equal(
      (await send({ ...claims, email: "other@example.test" }, path)).status,
      403,
    );
  }
  env.DB = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ status: "approved" }),
        all: async () => ({ results: [] }),
      }),
    }),
  };
  assert.equal((await send(claims, "/api/me")).status, 200);
  env.AUTH_SECRET = crypto.randomUUID();
  for (const path of lists)
    assert.equal((await send(claims, path)).status, 200);
  const temporary = await send(claims, "/api/temporary/battles");
  assert.equal(temporary.status, 503);
  assert.equal(temporary.headers.get("X-Temporary-Disabled"), "true");
  for (const invalid of [
    { email: "other@example.test" },
    { aud: ["other"] },
    { iss: "https://other.example.test" },
    { exp: 1 },
    { exp: undefined },
  ]) {
    assert.equal((await send({ ...claims, ...invalid })).status, 403);
  }
  assert.equal(
    (await worker.fetch(new Request("https://preview.example.test/"), env))
      .status,
    403,
  );
});

test("the deployed preview rejects scheduled temporary cleanup", async () => {
  const cron = "17 2 * * *";
  await assert.rejects(
    worker.scheduled({ cron }, { TEMPORARY_CLEANUP_CRON: cron }),
    /temporary_media_unverified/,
  );
});
