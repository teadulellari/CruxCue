import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { npmCommand } from "./npm-command.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const destination = resolve(root, "artifacts");
const cache = await mkdtemp(`${tmpdir()}/cruxcue-npm-cache-`);

try {
  await mkdir(destination, { recursive: true });
  const { stdout } = await execFileAsync(
    ...npmCommand([
      "pack",
      resolve(root, "packages/cli"),
      "--pack-destination",
      destination,
      "--cache",
      cache,
      "--json",
    ]),
    { cwd: root },
  );
  const result = JSON.parse(stdout);
  const filename = result[0]?.filename;
  if (typeof filename !== "string") throw new Error("npm pack returned no filename.");
  process.stdout.write(`${resolve(destination, filename)}\n`);
} finally {
  await rm(cache, { recursive: true, force: true });
}
