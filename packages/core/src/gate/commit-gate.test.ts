import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createCommitBypassAuthorization } from "../bypass/commit-bypass";
import { captureChangeIdentity } from "../git/change-identity";
import { loadOrCreateSigningKey } from "../receipt/signing-key";
import {
  listBypassAuditEvents,
  loadCommitBypassAuthorization,
  replaceCommitBypassAuthorization,
} from "../storage/bypass-store";
import { listPolicySkipEvents } from "../storage/policy-skip-store";
import { verifyPolicySkipEventSignature } from "./policy-skip";
import { evaluateCommitGate } from "./commit-gate";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("commit gate bypass", () => {
  it("allows a low-risk documentation commit and records a signed policy skip", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-skip-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const documentPath = join(repository, "README.md");
    await writeFile(documentPath, "# Project\n", "utf8");
    git(repository, ["add", "."]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);
    await writeFile(documentPath, "# Project\n\nDocumentation only.\n", "utf8");
    git(repository, ["add", "."]);
    const key = await loadOrCreateSigningKey(repository);

    await expect(evaluateCommitGate(repository)).resolves.toMatchObject({
      allowed: true,
      via: "policy_skip",
      event: { riskLevel: "low", reasonCodes: ["documentation_only"] },
    });
    const events = await listPolicySkipEvents(repository);
    expect(events).toHaveLength(1);
    expect(verifyPolicySkipEventSignature(events[0]!, key)).toBe(true);
  });

  it("atomically allows exactly one matching commit attempt and audits consumption", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const sourcePath = join(repository, "UserService.java");
    await writeFile(sourcePath, "class UserService {}\n", "utf8");
    git(repository, ["add", "."]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);
    await writeFile(sourcePath, "class UserService { void repair() {} }\n");
    git(repository, ["add", "."]);

    const now = new Date("2026-08-20T12:00:00.000Z");
    const identity = await captureChangeIdentity(repository);
    const key = await loadOrCreateSigningKey(repository);
    const authorization = createCommitBypassAuthorization(identity, key, {
      riskLevel: "high",
      reason: "Emergency repair while the model provider is unavailable.",
      createdAt: now,
    });
    await replaceCommitBypassAuthorization(
      repository,
      authorization,
      key,
      now,
    );

    const decisions = await Promise.all([
      evaluateCommitGate(repository, new Date(now.getTime() + 1_000)),
      evaluateCommitGate(repository, new Date(now.getTime() + 1_000)),
    ]);
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(1);
    expect(decisions.find((decision) => decision.allowed)).toMatchObject({
      allowed: true,
      via: "bypass",
    });
    await expect(loadCommitBypassAuthorization(repository)).rejects.toThrow(
      "No active one-use commit bypass",
    );
    const events = await listBypassAuditEvents(repository);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      outcome: "consumed",
      authorization: {
        authorizationId: authorization.authorizationId,
        reason: authorization.reason,
      },
    });

    const retry = await evaluateCommitGate(
      repository,
      new Date(now.getTime() + 2_000),
    );
    expect(retry).toMatchObject({
      allowed: false,
      reasons: expect.arrayContaining(["missing_commit_bypass"]),
    });
  });

  it("does not consume expired or staged-change-mismatched authorization", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-stale-bypass-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const sourcePath = join(repository, "Service.java");
    await writeFile(sourcePath, "class Service {}\n", "utf8");
    git(repository, ["add", "."]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);
    await writeFile(sourcePath, "class Service { void change() {} }\n");
    git(repository, ["add", "."]);
    const identity = await captureChangeIdentity(repository);
    const key = await loadOrCreateSigningKey(repository);
    const now = new Date("2026-08-20T12:00:00.000Z");
    const expired = createCommitBypassAuthorization(identity, key, {
      riskLevel: "medium",
      reason: "Provider outage requires this time-sensitive deployment.",
      createdAt: new Date(now.getTime() - 20 * 60 * 1_000),
    });
    await replaceCommitBypassAuthorization(repository, expired, key, now);
    await expect(evaluateCommitGate(repository, now)).resolves.toMatchObject({
      allowed: false,
      reasons: expect.arrayContaining(["bypass_expired"]),
    });
    await expect(loadCommitBypassAuthorization(repository)).resolves.toMatchObject({
      authorizationId: expired.authorizationId,
    });

    const current = createCommitBypassAuthorization(identity, key, {
      riskLevel: "medium",
      reason: "Provider outage still requires the deployment to proceed.",
      createdAt: now,
    });
    await replaceCommitBypassAuthorization(repository, current, key, now);
    git(repository, ["update-index", "--chmod=+x", "Service.java"]);
    await expect(evaluateCommitGate(repository, now)).resolves.toMatchObject({
      allowed: false,
      reasons: expect.arrayContaining([
        "bypass_staged_tree_changed",
        "bypass_change_id_changed",
      ]),
    });
    await expect(loadCommitBypassAuthorization(repository)).resolves.toMatchObject({
      authorizationId: current.authorizationId,
    });
    expect(await listBypassAuditEvents(repository)).toEqual([
      expect.objectContaining({ outcome: "superseded" }),
    ]);
  });
});
