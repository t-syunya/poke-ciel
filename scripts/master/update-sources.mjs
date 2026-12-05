import { readFile } from "node:fs/promises";
import { updateSources } from "./sources.mjs";
import { fileStorage } from "./storage.mjs";

const [, , root, manifestPath, output] = process.argv;
if (!root || !manifestPath || !output) {
  console.error(
    "Usage: node scripts/master/update-sources.mjs snapshot-directory manifest.json output-directory",
  );
  process.exitCode = 1;
} else {
  try {
    const result = await updateSources(
      root,
      JSON.parse(await readFile(manifestPath, "utf8")),
      fileStorage(output),
    );
    console.log(JSON.stringify(result));
    if (result.status !== "updated") process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
