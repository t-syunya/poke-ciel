import { verifyWithJwks } from "hono/jwt";
import { getPath } from "hono/utils/url";
import { createApi } from "../apps/api/src/app.mjs";
import { createDeploymentWorker } from "../apps/api/src/worker.mjs";
import { sha256 } from "../packages/storage/src/snapshots.mjs";
import fixture from "../tests/fixtures/m04-catalog.json" with { type: "json" };
import master from "./master.json" with { type: "json" };

const owner = "poke-ciel-private-trial";
// 保存済みの対戦が参照する旧版も、版を指定した場合は引き続き返す。
const files = new Map();
for (const data of [fixture.master, master]) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const digest = await sha256(bytes);
  const version = data.dataVersion;
  const key = `masters/${version}/${digest}.json`;
  files.set(`catalog/versions/${version}.sha256`, digest);
  files.set(`catalog/${key}`, bytes);
  if (data === master)
    files.set(
      "catalog/latest.json",
      JSON.stringify({ dataVersion: version, sha256: digest, key }),
    );
}
const catalog = {
  async get(key) {
    const value = files.get(key);
    if (value === undefined) return null;
    const response = new Response(value);
    const size =
      typeof value === "string"
        ? new TextEncoder().encode(value).length
        : value.length;
    return { body: response.body, size };
  },
};

const app = createDeploymentWorker((db, config) =>
  createApi(db, config, {
    handler: () => new Response(null, { status: 404 }),
    api: { getSession: async () => ({ user: { id: owner } }) },
  }),
);
const forbidden = () =>
  new Response("Access required", {
    status: 403,
    headers: { "Cache-Control": "no-store" },
  });

export default {
  async fetch(request, env, context) {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (
      !token ||
      !env.ACCESS_ISSUER ||
      !env.ACCESS_AUDIENCE ||
      !env.ACCESS_OWNER
    )
      return forbidden();
    try {
      const claims = await verifyWithJwks(token, {
        jwks_uri: new URL("/cdn-cgi/access/certs", env.ACCESS_ISSUER).href,
        allowedAlgorithms: ["RS256"],
        verification: { iss: env.ACCESS_ISSUER, aud: env.ACCESS_AUDIENCE },
      });
      if (typeof claims.exp !== "number" || claims.email !== env.ACCESS_OWNER)
        return forbidden();
    } catch {
      return forbidden();
    }
    // 別のWorkerでも続きを取得できるよう、一覧には共有の署名鍵を必須とする。
    const path = getPath(request);
    if (
      new URL(request.url).origin === env.ORIGIN &&
      (request.method === "GET" || request.method === "HEAD") &&
      (path === "/api/resources" || path === "/api/resources/trash") &&
      !env.AUTH_SECRET?.trim()
    )
      return Response.json(
        {
          code: "unavailable",
          requestId: crypto.randomUUID(),
          retryable: true,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    return app.fetch(request, { ...env, DATA: catalog }, context);
  },
  scheduled: (event, env) => app.scheduled(event, env),
};
