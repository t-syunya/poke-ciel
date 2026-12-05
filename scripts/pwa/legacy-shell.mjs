import { readFileSync } from "node:fs";
import config from "../../apps/web/vite.config.ts";

// Assemble a NEW release from an archived pre-PWA public build. Staging and
// publication belong to the caller; archives and browser databases stay intact.
export function prepareLegacyShell(files) {
  if (!(files instanceof Map) || !files.has("index.html"))
    throw new Error("invalid_legacy_shell");
  const result = new Map();
  const bundle = Object.create(null);
  for (const [path, bytes] of files) {
    // Never package API responses, private exports or another worker policy.
    if (
      typeof path !== "string" ||
      !(
        path === "index.html" ||
        /^assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:js|css|svg|png|webp|woff2?)$/.test(
          path,
        )
      ) ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength === 0
    )
      throw new Error("invalid_legacy_shell");
    const copy = Buffer.from(bytes);
    result.set(path, copy);
    bundle[path] = { type: "asset", source: copy };
  }
  if (![...result.keys()].some((path) => path.startsWith("assets/")))
    throw new Error("invalid_legacy_shell");
  // Include the public resources used by the generator's identity/install list.
  for (const path of ["manifest.webmanifest", "icon.svg"])
    result.set(
      path,
      readFileSync(new URL(`../../apps/web/public/${path}`, import.meta.url)),
    );
  config.plugins[0].generateBundle.call(
    {
      emitFile(asset) {
        if (asset.fileName !== "sw.js") throw new Error("invalid_shell_output");
        result.set("sw.js", Buffer.from(asset.source));
      },
    },
    {},
    bundle,
  );
  return result;
}
