import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_ENFORCEMENT_POLICY } from "./policy";
import {
  isIgnoredRepositoryPath,
  initializeRepositoryPolicyFile,
  loadRepositoryPolicy,
} from "./repository-policy";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

async function createRepository(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-policy-"));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  return repository;
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("repository policy", () => {
  it("creates the default repository configuration once without overwriting it", async () => {
    const repository = await createRepository();
    const first = await initializeRepositoryPolicyFile(repository);
    expect(first.created).toBe(true);
    expect(await readFile(first.configPath, "utf8")).toContain(
      "receiptTtlMinutes: 1440",
    );
    await writeFile(first.configPath, "version: 1\n", "utf8");
    const second = await initializeRepositoryPolicyFile(repository);
    expect(second).toEqual({ configPath: first.configPath, created: false });
    expect(await readFile(first.configPath, "utf8")).toBe("version: 1\n");
  });

  it("loads defaults and normalizes configured enforcement and privacy", async () => {
    const repository = await createRepository();
    const defaults = await loadRepositoryPolicy(repository);
    expect(defaults).toMatchObject({
      source: "default",
      enforcement: DEFAULT_ENFORCEMENT_POLICY,
      ignoredPaths: [".env", ".env.*", "**/.env", "**/.env.*"],
    });

    await writeFile(
      join(repository, ".cruxcue.yml"),
      [
        "version: 1",
        "enforcement:",
        "  receiptTtlMinutes: 90",
        "privacy:",
        "  ignoredPaths:",
        '    - "**/target/**"',
        '    - "src/generated/**"',
        '    - "**/target/**"',
        "risk:",
        "  highRiskPaths:",
        '    - "src/audit/**"',
        "",
      ].join("\n"),
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);
    const configured = await loadRepositoryPolicy(repository);
    expect(configured).toMatchObject({
      source: "repository",
      enforcement: {
        ...DEFAULT_ENFORCEMENT_POLICY,
        receiptTtlMinutes: 90,
        highRiskPaths: [
          ...DEFAULT_ENFORCEMENT_POLICY.highRiskPaths,
          "src/audit/**",
        ].sort(),
      },
      ignoredPaths: [
        ".env",
        ".env.*",
        "**/.env",
        "**/.env.*",
        "**/target/**",
        "src/generated/**",
      ],
    });
    expect(configured.enforcement.highRiskPaths).toContain("src/audit/**");
    expect(configured.policyHash).not.toBe(defaults.policyHash);
    expect(
      isIgnoredRepositoryPath("module/target/classes/App.class", configured.ignoredPaths),
    ).toBe(true);
    expect(
      isIgnoredRepositoryPath("src/main/App.java", configured.ignoredPaths),
    ).toBe(false);

    await writeFile(
      join(repository, ".cruxcue.yml"),
      'version: 1\nprivacy:\n  ignoredPaths: ["different/**"]\n',
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);
    const privacyOnly = await loadRepositoryPolicy(repository);
    expect(privacyOnly.policyHash).toBe(defaults.policyHash);
  });

  it("combines .gitignore and .cruxcueignore with environment-file defaults", async () => {
    const repository = await createRepository();
    await writeFile(
      join(repository, ".gitignore"),
      "target/\ngenerated/**\n",
      "utf8",
    );
    await writeFile(
      join(repository, ".cruxcueignore"),
      "secrets/**\n!secrets/example.txt\n",
      "utf8",
    );
    const policy = await loadRepositoryPolicy(repository);

    expect(isIgnoredRepositoryPath(".env.production", policy.ignoredPaths)).toBe(
      true,
    );
    expect(isIgnoredRepositoryPath("target/classes/App.class", policy.ignoredPaths)).toBe(
      true,
    );
    expect(isIgnoredRepositoryPath("secrets/key.txt", policy.ignoredPaths)).toBe(
      true,
    );
    expect(
      isIgnoredRepositoryPath("secrets/example.txt", policy.ignoredPaths),
    ).toBe(false);
  });

  it("fails closed with the invalid field path", async () => {
    const repository = await createRepository();
    await writeFile(
      join(repository, ".cruxcue.yml"),
      "version: 1\nenforcement:\n  receiptTtlMinutes: 0\n  surprise: true\n",
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);

    await expect(loadRepositoryPolicy(repository)).rejects.toThrow(
      /enforcement\.(receiptTtlMinutes|surprise)/,
    );
  });
});

it("migrates legacy policy and ignore files without resetting staged enforcement or overwriting new settings", async () => {
  const root = await createRepository();
  const legacy = "version: 1\nquestions:\n  mediumRisk: 2\n";
  await writeFile(join(root, ".vibecheck.yml"), legacy);
  await writeFile(join(root, ".vibecheckignore"), "private/**\n");
  git(root, ["add", ".vibecheck.yml"]);
  const result = await initializeRepositoryPolicyFile(root);
  expect(result.created).toBe(true);
  expect(await readFile(join(root, ".cruxcue.yml"), "utf8")).toBe(legacy);
  expect(await readFile(join(root, ".cruxcueignore"), "utf8")).toBe("private/**\n");
  expect((await loadRepositoryPolicy(root)).enforcement.mediumRiskBlockingQuestions).toBe(2);
  expect((await loadRepositoryPolicy(root)).ignoredPaths).toContain("private/**");
  const replacement = "version: 1\nquestions:\n  mediumRisk: 1\n";
  await writeFile(join(root, ".cruxcue.yml"), replacement);
  await initializeRepositoryPolicyFile(root);
  expect(await readFile(join(root, ".cruxcue.yml"), "utf8")).toBe(replacement);
  git(root, ["add", ".cruxcue.yml"]);
  expect((await loadRepositoryPolicy(root)).enforcement.mediumRiskBlockingQuestions).toBe(1);
});
