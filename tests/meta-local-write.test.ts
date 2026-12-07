import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalMetaRepository } from "../packages/meta/src/local";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("local meta failed-write retention", () => {
  async function setup() {
    const root = resolve(".cache/tmp");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(resolve(root, "meta-write-"));
    const store = new LocalMetaRepository(directory);
    await store.create("a".repeat(64), "old snapshot");
    const path = resolve(directory, "m06-synthetic.json");
    const before = await readFile(path, "utf8");
    return { directory, store, path, before };
  }

  it("removes a complete staging copy after rename failure and preserves the published state", async () => {
    const { directory, store, path, before } = await setup();
    vi.mocked(rename).mockRejectedValueOnce(new Error("rename failed"));
    await expect(store.create("b".repeat(64), "new snapshot")).rejects.toThrow(
      "rename failed",
    );
    expect(await readdir(directory)).toEqual(["m06-synthetic.json"]);
    expect(await readFile(path, "utf8")).toBe(before);
    // A rejected transaction must not poison the per-repository queue.
    await store.create("b".repeat(64), "new snapshot");
    expect(await store.read("b".repeat(64))).toBe("new snapshot");
  });

  it("closes and removes a partially written staging file", async () => {
    const { directory, store, path, before } = await setup();
    const realOpen = vi.mocked(open).getMockImplementation();
    if (!realOpen) throw new Error("missing real open");
    let closed = false;
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args);
      const write = handle.writeFile.bind(handle);
      const close = handle.close.bind(handle);
      vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
        await write("partial battle reference");
        throw new Error("disk write failed");
      });
      vi.spyOn(handle, "close").mockImplementationOnce(async () => {
        await close();
        closed = true;
      });
      return handle;
    });
    await expect(store.create("b".repeat(64), "new snapshot")).rejects.toThrow(
      "disk write failed",
    );
    expect(closed).toBe(true);
    expect(await readdir(directory)).toEqual(["m06-synthetic.json"]);
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("does not unlink another file when exclusive creation fails", async () => {
    const { directory, store, path, before } = await setup();
    vi.mocked(open).mockRejectedValueOnce(
      Object.assign(new Error("exclusive create failed"), { code: "EEXIST" }),
    );
    await expect(store.create("b".repeat(64), "new snapshot")).rejects.toThrow(
      "exclusive create failed",
    );
    expect(await readdir(directory)).toEqual(["m06-synthetic.json"]);
    expect(await readFile(path, "utf8")).toBe(before);
    expect(unlink).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])("cleans up close failure (write fails: %s)", async (failWrite) => {
    const { directory, store, path, before } = await setup();
    vi.mocked(rename).mockClear();
    const realOpen = vi.mocked(open).getMockImplementation();
    if (!realOpen) throw new Error("missing real open");
    const writeFailure = new Error("write failed");
    const closeFailure = new Error("close failed");
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args);
      const close = handle.close.bind(handle);
      if (failWrite)
        vi.spyOn(handle, "writeFile").mockRejectedValueOnce(writeFailure);
      vi.spyOn(handle, "close").mockImplementationOnce(async () => {
        await close();
        throw closeFailure;
      });
      return handle;
    });
    const write = store.create("b".repeat(64), "new snapshot");
    if (failWrite)
      await expect(write).rejects.toMatchObject({
        errors: [writeFailure, closeFailure],
      });
    else await expect(write).rejects.toBe(closeFailure);
    expect(await readdir(directory)).toEqual(["m06-synthetic.json"]);
    expect(await readFile(path, "utf8")).toBe(before);
    expect(rename).not.toHaveBeenCalled();
    await store.create("b".repeat(64), "new snapshot");
    expect(await store.read("b".repeat(64))).toBe("new snapshot");
  });

  it("reports cleanup failure together with the original write failure", async () => {
    const { directory, store, path, before } = await setup();
    const failure = new Error("rename failed");
    const cleanupFailure = new Error("unlink failed");
    vi.mocked(rename).mockRejectedValueOnce(failure);
    vi.mocked(unlink).mockRejectedValueOnce(cleanupFailure);
    await expect(
      store.create("b".repeat(64), "new snapshot"),
    ).rejects.toMatchObject({
      errors: [failure, cleanupFailure],
    });
    expect(await readFile(path, "utf8")).toBe(before);
    const staging = (await readdir(directory)).filter((name) =>
      name.endsWith(".tmp"),
    );
    expect(staging).toHaveLength(1);
    const temporary = staging[0];
    if (!temporary) throw new Error("missing staging copy");
    // Only remove the synthetic staging copy produced by this test.
    await unlink(resolve(directory, temporary));
  });
});
