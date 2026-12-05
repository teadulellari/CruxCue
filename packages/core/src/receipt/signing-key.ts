import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { runGit } from "../git/git-command";
import {
  withLocalStateLock,
  writePrivateFileAtomically,
} from "../storage/versioned-json-store";

const KEY_PATTERN = /^v1:([0-9a-f]{64})\n?$/;

export class SigningKeyNotFoundError extends Error {
  constructor() {
    super("No CruxCue signing key exists for this repository.");
    this.name = "SigningKeyNotFoundError";
  }
}

async function signingKeyPath(workingDirectory: string): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "signing-key");
}

function parseKey(serialized: string): Buffer {
  const match = KEY_PATTERN.exec(serialized);
  if (match?.[1] === undefined) {
    throw new Error("The repository's CruxCue signing key is invalid.");
  }
  return Buffer.from(match[1], "hex");
}

async function readKey(path: string): Promise<Buffer> {
  return parseKey(await readFile(path, "utf8"));
}

export async function loadSigningKey(
  workingDirectory: string,
): Promise<Buffer> {
  const path = await signingKeyPath(workingDirectory);
  try {
    return await readKey(path);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") throw new SigningKeyNotFoundError();
    throw error;
  }
}

export async function loadOrCreateSigningKey(
  workingDirectory: string,
): Promise<Buffer> {
  const path = await signingKeyPath(workingDirectory);
  try {
    return await readKey(path);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code !== "ENOENT") throw error;
  }

  return await withLocalStateLock(path, async () => {
    try {
      return await readKey(path);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      if (code !== "ENOENT") throw error;
    }
    const key = randomBytes(32);
    await writePrivateFileAtomically(path, `v1:${key.toString("hex")}\n`);
    return key;
  });
}
