import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareLegacyShell } from "./legacy-shell.mjs";

// Read only a trusted, immutable public build. Reject links and special files
// rather than following them into an export or a different project.
export async function stageLegacyShell(archivePath, outputPath) {
  const archive = resolve(archivePath);
  const output = resolve(outputPath);
  if (!(await lstat(archive)).isDirectory())
    throw new Error("invalid_legacy_archive");
  const source = await realpath(archive);
  const parent = await realpath(dirname(output));
  const destination = join(parent, relative(dirname(output), output));
  const inside = relative(source, destination);
  if (!inside || (!inside.startsWith("../") && inside !== ".."))
    throw new Error("overlapping_legacy_output");
  const files = new Map();
  async function read(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = `${prefix}${entry.name}`;
      const path = join(directory, entry.name);
      if (
        entry.isDirectory() &&
        (name === "assets" || name.startsWith("assets/"))
      ) {
        await read(path, `${name}/`);
      } else if (entry.isFile()) {
        const file = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          if (!(await file.stat()).isFile())
            throw new Error("invalid_legacy_archive");
          files.set(name, await file.readFile());
        } finally {
          await file.close();
        }
      } else throw new Error("invalid_legacy_archive");
    }
  }
  await read(source);
  const release = prepareLegacyShell(files);
  // Exclusive reservation: never merge with or overwrite an existing release.
  // On I/O failure the incomplete directory is retained for inspection; callers
  // must only serve the path after this function returns successfully.
  await mkdir(destination);
  for (const [path, bytes] of release) {
    await mkdir(dirname(join(destination, path)), { recursive: true });
    await writeFile(join(destination, path), bytes, { flag: "wx" });
  }
  return { output: destination, files: [...release.keys()].sort() };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv.length !== 4) {
    process.stderr.write(
      "Usage: node --experimental-strip-types scripts/pwa/stage-legacy-shell.mjs ARCHIVE NEW_OUTPUT\n",
    );
    process.exitCode = 1;
  } else {
    try {
      const result = await stageLegacyShell(process.argv[2], process.argv[3]);
      process.stdout.write(
        `Prepared ${result.files.length} public files locally.\n`,
      );
    } catch {
      process.stderr.write(
        "Legacy shell staging failed; no release was published.\n",
      );
      process.exitCode = 1;
    }
  }
}
