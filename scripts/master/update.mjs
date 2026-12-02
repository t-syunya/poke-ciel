import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkTeam, updateMaster } from "./catalog.mjs";
import { fileStorage } from "./storage.mjs";

// The regression fixture must be pinned together with the candidate. No default
// pass and no network fetch: missing regressions prevent promotion.
export async function updateFiles(bundlePath, manifestPath, outputPath) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  return updateMaster({
    acquire: () => readFile(bundlePath),
    pin: manifest.pin,
    storage: fileStorage(outputPath),
    regress: async (master) => {
      const cases = manifest.regressions;
      if (!Array.isArray(cases) || !cases.length) return false;
      if (
        !master.rulesets.every((rule) =>
          ["legal", "illegal"].every((expected) =>
            cases.some(
              (entry) =>
                entry.rulesetId === rule.id && entry.expected === expected,
            ),
          ),
        )
      )
        return false;
      return cases.every(
        (entry) =>
          ["legal", "illegal", "unsupported"].includes(entry.expected) &&
          checkTeam(master, entry.rulesetId, entry.team).status ===
            entry.expected,
      );
    },
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [, , bundle, manifest, output] = process.argv;
  if (!bundle || !manifest || !output) {
    console.error(
      "Usage: node scripts/master/update.mjs bundle.json manifest.json output-directory",
    );
    process.exitCode = 1;
  } else {
    try {
      const result = await updateFiles(bundle, manifest, output);
      console.log(JSON.stringify(result));
      if (result.status !== "updated") process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
