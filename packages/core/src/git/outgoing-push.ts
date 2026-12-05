import { createHash } from "node:crypto";

import {
  GitObjectIdSchema,
  OutgoingPushSnapshotSchema,
  PushRefUpdateSchema,
  Sha256DigestSchema,
  type OutgoingCommit,
  type OutgoingPushSnapshot,
  type PushRefUpdate,
} from "../domain/schemas";
import { computeChangeId, resolveRepositoryIdentity } from "./change-identity";
import { runGit } from "./git-command";

function isZeroOid(oid: string): boolean {
  return /^0+$/.test(oid);
}

export function parsePrePushProtocol(input: string): readonly PushRefUpdate[] {
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new Error("The pre-push protocol did not contain any ref updates.");
  }
  return lines.map((line, index) => {
    const fields = line.split(/\s+/);
    if (fields.length !== 4) {
      throw new Error(`Invalid pre-push protocol line ${index + 1}.`);
    }
    const [localRef, localOid, remoteRef, remoteOid] = fields as [
      string,
      string,
      string,
      string,
    ];
    return PushRefUpdateSchema.parse({
      localRef,
      localOid: GitObjectIdSchema.parse(localOid),
      remoteRef,
      remoteOid: GitObjectIdSchema.parse(remoteOid),
      deletion: isZeroOid(localOid),
    });
  });
}

async function emptyTreeOid(repositoryRoot: string): Promise<string> {
  return await runGit(["hash-object", "-t", "tree", "--stdin"], {
    cwd: repositoryRoot,
    input: "",
  });
}

async function commitsForUpdate(
  repositoryRoot: string,
  remote: string,
  update: PushRefUpdate,
): Promise<readonly string[]> {
  if (update.deletion) return [];
  const args = isZeroOid(update.remoteOid)
    ? [
        "rev-list",
        "--reverse",
        update.localOid,
        "--not",
        `--remotes=${remote}`,
      ]
    : ["rev-list", "--reverse", `${update.remoteOid}..${update.localOid}`];
  const output = await runGit(args, {
    cwd: repositoryRoot,
    trimOutput: false,
  });
  return output
    .split(/\r?\n/)
    .map((oid) => oid.trim())
    .filter((oid) => oid.length > 0)
    .map((oid) => GitObjectIdSchema.parse(oid));
}

async function resolveCommit(
  repositoryRoot: string,
  repositoryId: string,
  oid: string,
  localRefs: readonly string[],
): Promise<OutgoingCommit> {
  const [parentsLine, treeOid, rootBaseOid] = await Promise.all([
    runGit(["rev-list", "--parents", "-n", "1", oid], {
      cwd: repositoryRoot,
    }),
    runGit(["rev-parse", `${oid}^{tree}`], { cwd: repositoryRoot }),
    emptyTreeOid(repositoryRoot),
  ]);
  const parentOids = parentsLine.split(/\s+/).slice(1);
  const firstParentOid = parentOids[0] ?? rootBaseOid;
  return {
    oid: GitObjectIdSchema.parse(oid),
    firstParentOid: GitObjectIdSchema.parse(firstParentOid),
    treeOid: GitObjectIdSchema.parse(treeOid),
    changeId: computeChangeId(repositoryId, firstParentOid, treeOid),
    localRefs: [...new Set(localRefs)].sort(),
  };
}

function outgoingHash(
  updates: readonly PushRefUpdate[],
  commits: readonly OutgoingCommit[],
): string {
  const canonical = JSON.stringify({
    version: 1,
    updates: updates
      .map((update) => ({
        localRef: update.localRef,
        localOid: update.localOid,
        remoteRef: update.remoteRef,
        remoteOid: update.remoteOid,
        deletion: update.deletion,
      }))
      .sort((left, right) =>
        `${left.localRef}\0${left.remoteRef}`.localeCompare(
          `${right.localRef}\0${right.remoteRef}`,
        ),
      ),
    commits: commits.map((commit) => commit.oid).sort(),
  });
  return Sha256DigestSchema.parse(
    `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`,
  );
}

export async function resolveOutgoingPush(
  workingDirectory: string,
  remote: string,
  protocolInput: string,
  capturedAt = new Date(),
): Promise<OutgoingPushSnapshot> {
  if (remote.trim().length === 0) throw new Error("A Git remote name is required.");
  const { repositoryRoot, repositoryId } =
    await resolveRepositoryIdentity(workingDirectory);
  const updates = parsePrePushProtocol(protocolInput);
  const refsByCommit = new Map<string, string[]>();
  for (const update of updates) {
    for (const oid of await commitsForUpdate(repositoryRoot, remote, update)) {
      const refs = refsByCommit.get(oid) ?? [];
      refs.push(update.localRef);
      refsByCommit.set(oid, refs);
    }
  }
  const commits = await Promise.all(
    [...refsByCommit].map(async ([oid, localRefs]) =>
      await resolveCommit(repositoryRoot, repositoryId, oid, localRefs),
    ),
  );
  return OutgoingPushSnapshotSchema.parse({
    version: 1,
    repositoryId,
    remote: remote.trim(),
    updates,
    commits,
    outgoingCommitSetHash: outgoingHash(updates, commits),
    capturedAt: capturedAt.toISOString(),
  });
}
