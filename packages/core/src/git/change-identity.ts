import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import {
  ChangeIdentitySchema,
  type ChangeIdentity,
} from "../domain/schemas";
import {
  GitCommandError,
  runGit,
  type GitEnvironment,
} from "./git-command";

const CHANGE_ID_PREFIX = "cruxcue-change-id-v1";
const REPOSITORY_ID_PREFIX = "cruxcue-repository-id-v1";

function sha256(parts: readonly string[]): `sha256:${string}` {
  const hash = createHash("sha256");

  for (const part of parts) {
    hash.update(part, "utf8");
    hash.update("\0", "utf8");
  }

  return `sha256:${hash.digest("hex")}`;
}

async function resolveBaseCommit(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string> {
  try {
    return await runGit(["rev-parse", "--verify", "HEAD^{commit}"], {
      cwd: repositoryRoot,
      environment,
    });
  } catch (error) {
    if (!(error instanceof GitCommandError)) {
      throw error;
    }

    return await runGit(["hash-object", "-t", "tree", "--stdin"], {
      cwd: repositoryRoot,
      environment,
      input: "",
    });
  }
}

export function computeChangeId(
  repositoryId: string,
  baseCommitOid: string,
  indexTreeOid: string,
): `sha256:${string}` {
  return sha256([
    CHANGE_ID_PREFIX,
    repositoryId,
    baseCommitOid,
    indexTreeOid,
  ]);
}

export async function resolveRepositoryIdentity(
  workingDirectory: string,
  environment?: GitEnvironment,
): Promise<{ readonly repositoryRoot: string; readonly repositoryId: `sha256:${string}` }> {
  const discoveredRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
    environment,
  });
  const repositoryRoot = await realpath(discoveredRoot);
  const commonGitDirectory = await realpath(
    await runGit(
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: repositoryRoot, environment },
    ),
  );
  return {
    repositoryRoot,
    repositoryId: sha256([REPOSITORY_ID_PREFIX, commonGitDirectory]),
  };
}

async function writeIndexTreeWithoutRepositoryMutation(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string> {
  if (environment?.GIT_INDEX_FILE !== undefined) {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "cruxcue-candidate-tree-"),
    );
    const temporaryIndex = join(temporaryDirectory, "index");
    const temporaryObjects = join(temporaryDirectory, "objects");
    try {
      await Promise.all([
        copyFile(environment.GIT_INDEX_FILE, temporaryIndex),
        mkdir(temporaryObjects, { recursive: true }),
      ]);
      const alternates = [
        environment.GIT_OBJECT_DIRECTORY,
        environment.GIT_ALTERNATE_OBJECT_DIRECTORIES,
      ].filter((value): value is string => value !== undefined && value.length > 0);
      return await runGit(["write-tree"], {
        cwd: repositoryRoot,
        environment: {
          ...environment,
          GIT_INDEX_FILE: temporaryIndex,
          GIT_OBJECT_DIRECTORY: temporaryObjects,
          ...(alternates.length === 0
            ? {}
            : { GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates.join(delimiter) }),
        },
      });
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-index-tree-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const temporaryObjects = join(temporaryDirectory, "objects");

  try {
    const repositoryIndex = await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "index"],
      { cwd: repositoryRoot },
    );
    const repositoryObjects = await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
      { cwd: repositoryRoot },
    );

    await mkdir(temporaryObjects, { recursive: true });
    try {
      await copyFile(repositoryIndex, temporaryIndex);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error
          ? String(error.code)
          : undefined;
      if (code !== "ENOENT") {
        throw error;
      }
    }

    return await runGit(["write-tree"], {
      cwd: repositoryRoot,
      environment: {
        GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
        GIT_INDEX_FILE: temporaryIndex,
        GIT_OBJECT_DIRECTORY: temporaryObjects,
      },
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function captureChangeIdentity(
  workingDirectory: string,
  options: { readonly environment?: GitEnvironment } = {},
): Promise<ChangeIdentity> {
  const { repositoryRoot, repositoryId } =
    await resolveRepositoryIdentity(workingDirectory, options.environment);
  let branch: string;
  try {
    branch = await runGit(["symbolic-ref", "--short", "HEAD"], {
      cwd: repositoryRoot,
      environment: options.environment,
    });
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    branch = "DETACHED";
  }
  const baseCommitOid = await resolveBaseCommit(
    repositoryRoot,
    options.environment,
  );
  const indexTreeOid = await writeIndexTreeWithoutRepositoryMutation(
    repositoryRoot,
    options.environment,
  );
  const changeId = computeChangeId(repositoryId, baseCommitOid, indexTreeOid);

  return ChangeIdentitySchema.parse({
    version: 1,
    repositoryId,
    repositoryRoot,
    branch,
    baseCommitOid,
    indexTreeOid,
    changeId,
  });
}
