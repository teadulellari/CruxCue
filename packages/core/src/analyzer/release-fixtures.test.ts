import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildQuestionContextPackage } from "../ai/context-package";
import { analyzeStagedChanges } from "./staged-analysis";

const repositories: string[] = [];

function git(repository: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    stdio: "pipe",
  });
}

async function fixtureRepository(name: string): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), `cruxcue-${name}-`));
  repositories.push(repository);
  await cp(resolve("fixtures", name), repository, { recursive: true });
  git(repository, "init", "-q", "--initial-branch=main");
  git(repository, "add", ".");
  git(
    repository,
    "-c",
    "user.name=CruxCue",
    "-c",
    "user.email=fixtures@cruxcue.invalid",
    "commit",
    "-qm",
    "fixture baseline",
  );
  return repository;
}

async function applyScenario(
  fixture: string,
  patch: string,
  ...files: string[]
): Promise<Awaited<ReturnType<typeof analyzeStagedChanges>>> {
  const repository = await fixtureRepository(fixture);
  git(repository, "apply", `scenarios/${patch}`);
  git(repository, "add", ...files);
  return analyzeStagedChanges(repository);
}

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("public release fixtures", () => {
  it("analyzes TypeScript symbols and finds their tests", async () => {
    const analysis = await applyScenario(
      "typescript-sample",
      "add-bulk-discount.patch",
      "src/pricing.ts",
    );

    expect(analysis.sourceChanges.filter(change => change.revision !== "before" && !change.contextOnly)).toEqual([
      expect.objectContaining({
        file: "src/pricing.ts",
        language: "typescript",
        symbol: "calculateTotal",
        analyzer: "universal",
      }),
    ]);
    expect(analysis.relevantTests).toContainEqual(
      expect.objectContaining({ file: "test/pricing.test.ts" }),
    );
  });

  it("analyzes Go functions and finds conventional tests", async () => {
    const analysis = await applyScenario(
      "go-sample",
      "add-bulk-discount.patch",
      "pricing/pricing.go",
    );

    expect(analysis.sourceChanges.filter(change => change.revision !== "before" && !change.contextOnly)).toEqual([
      expect.objectContaining({
        file: "pricing/pricing.go",
        language: "go",
        symbol: "Total",
        analyzer: "universal",
      }),
    ]);
    expect(analysis.relevantTests).toContainEqual(
      expect.objectContaining({ file: "pricing/pricing_test.go" }),
    );
  });

  it("keeps multiple languages in one review context", async () => {
    const analysis = await applyScenario(
      "mixed-language-sample",
      "add-audit-metadata.patch",
      "internal/audit/audit.go",
      "src/session.ts",
    );
    expect(new Set(analysis.sourceChanges.map(({ language }) => language))).toEqual(
      new Set(["go", "typescript"]),
    );

    const context = await buildQuestionContextPackage(analysis, {
      provider: "fake",
      model: "release-fixture",
    });
    expect(new Set(context.snippets.map(({ file }) => file))).toEqual(
      new Set(["internal/audit/audit.go", "src/session.ts"]),
    );
  });

  it("records binary changes without sending binary content", async () => {
    const recipe = JSON.parse(
      await readFile(resolve("fixtures/edge-cases/scenarios.json"), "utf8"),
    ).binary;
    const repository = await fixtureRepository("edge-cases");
    const path = join(repository, recipe.file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(recipe.baselineBase64, "base64"));
    git(repository, "add", recipe.file);
    git(
      repository,
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=fixtures@cruxcue.invalid",
      "commit",
      "-qm",
      "add binary baseline",
    );
    await writeFile(path, Buffer.from(recipe.changedBase64, "base64"));
    git(repository, "add", recipe.file);

    const analysis = await analyzeStagedChanges(repository);
    expect(analysis.changedFiles).toContain(recipe.file);
    expect(analysis.sourceChanges).toEqual([]);
  });

  it("bounds context extracted from an oversized source file", async () => {
    const recipe = JSON.parse(
      await readFile(resolve("fixtures/edge-cases/scenarios.json"), "utf8"),
    ).oversized;
    const repository = await fixtureRepository("edge-cases");
    const path = join(repository, recipe.file);
    await mkdir(dirname(path), { recursive: true });
    const lines = Array.from(
      { length: recipe.lineCount },
      (_, index) => `export const catalogItem${index + 1} = ${index + 1};`,
    );
    await writeFile(path, `${lines.join("\n")}\n`);
    git(repository, "add", recipe.file);
    git(
      repository,
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=fixtures@cruxcue.invalid",
      "commit",
      "-qm",
      "add oversized baseline",
    );
    lines[recipe.changedLine - 1] =
      `export const catalogItem${recipe.changedLine} = "changed";`;
    await writeFile(path, `${lines.join("\n")}\n`);
    git(repository, "add", recipe.file);

    const analysis = await analyzeStagedChanges(repository);
    expect(analysis.sourceChanges).toHaveLength(2);
    expect(analysis.sourceChanges.some(change => change.revision === "before")).toBe(true);
    expect(analysis.sourceChanges[0]?.source.split("\n").length).toBeLessThanOrEqual(
      160,
    );
    const context = await buildQuestionContextPackage(analysis, {
      provider: "fake",
      model: "release-fixture",
    });
    expect(context.approximateBytes).toBeLessThan(32_000);
  });
});
