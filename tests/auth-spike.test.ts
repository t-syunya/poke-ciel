import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { expect, it } from "vitest";
import {
  applicationDDL,
  authOptions,
  createSpike,
} from "../scripts/auth/spike.mjs";

const config = {
  origin: "http://127.0.0.1:8799",
  secret: "local-test-only-secret-32-characters-long",
  local: true,
};

it("rejects unsafe local login and incomplete providers", () => {
  expect(() =>
    authOptions(null, { ...config, origin: "https://example.com" }),
  ).toThrow("loopback");
  expect(() =>
    authOptions(null, { ...config, google: { clientId: "fixture" } }),
  ).toThrow("incomplete");
  const options = authOptions(null, {
    ...config,
    local: false,
    discord: { clientId: "fixture", clientSecret: "fixture" },
    google: { clientId: "fixture", clientSecret: "fixture" },
  });
  expect(options.emailAndPassword.enabled).toBe(false);
  expect(Object.keys(options.socialProviders)).toEqual(["discord", "google"]);
});

it("authenticates, approves, suspends existing sessions and isolates owners", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    await (await getMigrations(authOptions(db, config))).runMigrations();
    for (const ddl of applicationDDL) db.exec(ddl);
    const sql = {
      first: async (query: string, ...args: string[]) =>
        db.prepare(query).get(...args),
    };
    const { app } = createSpike(db, sql, config);
    const oauth = createSpike(db, sql, {
      ...config,
      local: false,
      discord: { clientId: "fixture-discord", clientSecret: "fixture-only" },
      google: { clientId: "fixture-google", clientSecret: "fixture-only" },
    });
    for (const provider of ["discord", "google"]) {
      const response = await oauth.app.request(
        `${config.origin}/api/auth/sign-in/social`,
        {
          method: "POST",
          headers: {
            origin: config.origin,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            provider,
            callbackURL: `${config.origin}/`,
            disableRedirect: true,
          }),
        },
      );
      expect(response.status).toBe(200);
      const url = new URL((await response.json()).url);
      expect(url.searchParams.get("client_id")).toBe(`fixture-${provider}`);
      expect(url.searchParams.get("redirect_uri")).toBe(
        `${config.origin}/api/auth/callback/${provider}`,
      );
      expect(url.searchParams.get("state")).toBeTruthy();
    }
    async function request(
      path: string,
      cookie = "",
      body?: object,
      origin = config.origin,
    ) {
      return app.request(`${config.origin}${path}`, {
        method: body ? "POST" : "GET",
        headers: { cookie, origin, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    async function signup(name: string) {
      const response = await request("/api/auth/sign-up/email", "", {
        email: `${name}@example.test`,
        password: "fixture-password-1234",
        name,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toMatch(/HttpOnly/i);
      expect(response.headers.get("set-cookie")).toMatch(/SameSite=Lax/i);
      const data = await response.json();
      return {
        id: data.user.id as string,
        cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
      };
    }
    const admin = await signup("admin");
    const alice = await signup("alice");
    const bob = await signup("bob");
    expect(
      (
        await request("/api/auth/sign-in/email", "", {
          email: "alice@example.test",
          password: "wrong-password",
        })
      ).status,
    ).toBe(401);
    const login = await request("/api/auth/sign-in/email", "", {
      email: "alice@example.test",
      password: "fixture-password-1234",
    });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect((await request("/private/me")).status).toBe(401);
    expect(
      (await request("/private/me", "better-auth.session_token=forged")).status,
    ).toBe(401);
    expect((await request("/private/me", alice.cookie)).status).toBe(403);
    db.prepare("INSERT INTO access VALUES (?,'approved','admin')").run(
      admin.id,
    );
    for (const user of [alice, bob])
      expect(
        (
          await request(`/private/access/${user.id}`, admin.cookie, {
            status: "approved",
          })
        ).status,
      ).toBe(200);
    expect(
      (
        await request(`/private/access/${bob.id}`, alice.cookie, {
          status: "suspended",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/private/access/${admin.id}`, admin.cookie, {
          status: "suspended",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/private/access/${bob.id}`, admin.cookie, {
          status: "invalid",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("/private/access/missing", admin.cookie, {
          status: "approved",
        })
      ).status,
    ).toBe(404);
    db.prepare("INSERT INTO item VALUES ('fixture',?,'original')").run(
      alice.id,
    );
    expect((await request("/private/items/fixture", alice.cookie)).status).toBe(
      200,
    );
    expect((await request("/private/items/fixture", bob.cookie)).status).toBe(
      404,
    );
    expect((await request("/private/items/missing", alice.cookie)).status).toBe(
      404,
    );
    expect(
      (await request("/private/items/fixture", bob.cookie, { value: "attack" }))
        .status,
    ).toBe(404);
    expect(
      (
        await request("/private/items/fixture", alice.cookie, {
          value: "",
          ownerId: bob.id,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("/private/items/fixture", alice.cookie, {
          value: "x".repeat(1001),
        })
      ).status,
    ).toBe(400);
    for (const value of ["", "x".repeat(1000)])
      expect(
        (await request("/private/items/fixture", alice.cookie, { value }))
          .status,
      ).toBe(200);
    expect(
      (
        await request(
          "/private/items/fixture",
          alice.cookie,
          { value: "attack" },
          "https://evil.test",
        )
      ).status,
    ).toBe(403);
    await request(`/private/access/${alice.id}`, admin.cookie, {
      status: "suspended",
    });
    expect((await request("/private/me", alice.cookie)).status).toBe(403);
    await request(`/private/access/${alice.id}`, admin.cookie, {
      status: "approved",
    });
    expect((await request("/private/me", alice.cookie)).status).toBe(200);
    expect((await request("/api/auth/sign-out", alice.cookie, {})).status).toBe(
      200,
    );
    expect((await request("/private/me", alice.cookie)).status).toBe(401);
    db.prepare("UPDATE session SET expiresAt=0 WHERE userId=?").run(bob.id);
    expect((await request("/private/me", bob.cookie)).status).toBe(401);
  } finally {
    db.close();
  }
});
