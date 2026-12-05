import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withWorkingTreeCandidateIndex } from "../git/working-tree-candidate";
import { analyzeStagedChanges } from "./staged-analysis";
import { buildQuestionContextPackage } from "../ai/context-package";

it.each(["payment-retry", "removed-authorization", "response-compatibility", "cosmetic-distraction", "missing-context", "mixed-priorities"])(
  "prepares %s for the extension's unstaged review workflow", async name => {
    const fixture = JSON.parse(execFileSync(process.execPath, [resolve("scripts/prepare-question-quality-fixture.mjs"), name], { encoding: "utf8" }));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: fixture.repository, encoding: "utf8" });
    try {
      const status = git("status", "--porcelain");
      expect(git("diff", "--cached", "--name-only")).toBe("");
      expect(git("diff", "--name-only").trim()).not.toBe("");
      expect(status).not.toContain(".vscode");
      await withWorkingTreeCandidateIndex(fixture.repository, async ({ repositoryRoot, environment }) => {
        const analysis = await analyzeStagedChanges(repositoryRoot, { environment });
        const context = await buildQuestionContextPackage(analysis, { provider: "fake", model: "test", gitEnvironment: environment, goal: fixture.goal });
        expect(context.coverage?.complete).toBe(true);
        expect(context.snippets.some(s => s.kind.startsWith("changed_") && !s.contextOnly)).toBe(true);
        expect(context.workContext?.goal).toBe(fixture.goal);
      });
      expect(git("status", "--porcelain")).toBe(status);
    } finally {
      await rm(fixture.repository, { recursive: true, force: true });
    }
  },
);
