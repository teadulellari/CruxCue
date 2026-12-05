import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const fault = vi.hoisted(() => ({ operation: "" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      if (args[1] === "r" && fault.operation === "directory-open") {
        throw Object.assign(new Error("Permission denied opening directory"), { code: "EPERM" });
      }
      const handle = await fs.open(...args);
      const directory = (await handle.stat()).isDirectory();
      if (fault.operation === (directory ? "directory-sync" : "file-sync")) {
        handle.sync = async () => { throw Object.assign(new Error("Unsupported sync"), { code: "EPERM" }); };
      }
      return handle;
    },
  };
});
import { writePrivateFileAtomically } from "./versioned-json-store";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const directories: string[] = [];
afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  fault.operation = "";
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
async function destination(platformName: string, operation: string) {
  const root = await mkdtemp(join(tmpdir(), "cruxcue-durability-"));
  directories.push(root);
  Object.defineProperty(process, "platform", { ...platform, value: platformName });
  fault.operation = operation;
  return join(root, "record.json");
}

it("retains synced file data when Windows cannot flush the directory handle", async () => {
  const path = await destination("win32", "directory-sync");
  await writePrivateFileAtomically(path, "complete record");
  expect(await readFile(path, "utf8")).toBe("complete record");
});
it("keeps POSIX directory permission failures fatal", async () => {
  const path = await destination("linux", "directory-sync");
  await expect(writePrivateFileAtomically(path, "record")).rejects.toMatchObject({ code: "EPERM" });
});
it("never accepts a failed file flush on Windows", async () => {
  const path = await destination("win32", "file-sync");
  await expect(writePrivateFileAtomically(path, "record")).rejects.toMatchObject({ code: "EPERM" });
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});
it("keeps Windows directory-open permission failures fatal", async () => {
  const path = await destination("win32", "directory-open");
  await expect(writePrivateFileAtomically(path, "record")).rejects.toMatchObject({ code: "EPERM" });
});
