import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";

import { GitCommandError, runGit } from "./git-command";

describe("runGit", () => {
  it("allows successful commands that do not read empty or omitted stdin", async () => {
    for (const input of [undefined, ""]) {
      await expect(runGit(["--version"], { cwd: process.cwd(), ...(input === undefined ? {} : { input }) }))
        .resolves.toMatch(/^git version /);
    }
  });
  it("delivers all nonempty input to commands that consume it", async () => {
    const input = "source text\n".repeat(100_000);
    const expected = createHash("sha1").update(`blob ${Buffer.byteLength(input)}\0${input}`).digest("hex");
    await expect(runGit(["hash-object", "--stdin"], { cwd: process.cwd(), input })).resolves.toBe(expected);
  });
  it("reports Git's exit failure when it closes before consuming stdin", async () => {
    await expect(
      runGit(["--definitely-not-a-real-git-option"], {
        cwd: process.cwd(),
        input: "x".repeat(1_000_000),
      }),
    ).rejects.toBeInstanceOf(GitCommandError);
  });
});
