import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeStagedChanges } from "./staged-analysis";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      LC_ALL: "C",
    },
  }).trim();
}

async function createRepository(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-analysis-"));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  return repository;
}

function commitBaseline(repository: string): void {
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
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("analyzeStagedChanges", () => {
  it("extracts the changed Spring method and relevant test from the cache fixture", async () => {
    const repository = await createRepository();
    await cp(resolve("fixtures/spring-boot-sample"), repository, {
      recursive: true,
    });
    commitBaseline(repository);
    git(repository, ["apply", "scenarios/add-user-cache.patch"]);
    git(repository, [
      "add",
      "src/main/java/dev/cruxcue/sample/user/UserService.java",
    ]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.changedFiles).toEqual([
      "src/main/java/dev/cruxcue/sample/user/UserService.java",
    ]);
    expect(snapshot.risk).toEqual({
      level: "medium",
      reasons: [
        "Cache behavior changed in UserService.getUser.",
      ],
      reasonCodes: ["cache_behavior"],
    });
    expect(snapshot.javaChanges).toHaveLength(1);
    expect(snapshot.javaChanges[0]).toMatchObject({
      className: "UserService",
      classKind: "class",
      symbolName: "getUser",
      symbolKind: "method",
      springStereotype: "Service",
      parserHasError: false,
    });
    expect(snapshot.javaChanges[0]?.annotations).toEqual([
      "Service",
      "Cacheable",
    ]);
    expect(snapshot.javaChanges[0]?.source).toContain('@Cacheable("users")');
    expect(snapshot.javaChanges[0]?.implementedInterfaces).toEqual([]);
    expect(snapshot.javaChanges[0]?.injectedDependencies).toEqual([
      {
        name: "userRepository",
        type: "UserRepository",
        injection: "constructor",
      },
    ]);
    expect(snapshot.javaChanges[0]?.directCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ receiver: "userRepository", method: "findById" }),
      ]),
    );
    expect(snapshot.javaChanges[0]?.repositoryOperations).toEqual([
      { repository: "userRepository", method: "findById", kind: "read" },
    ]);
    expect(snapshot.javaChanges[0]?.configurationKeys).toEqual([]);
    expect(snapshot.relevantTests).toEqual([
      {
        file: "src/test/java/dev/cruxcue/sample/user/UserServiceTest.java",
        relatedClass: "UserService",
        reason: "Test class name matches UserService.",
      },
    ]);
    expect(snapshot.changeMap.entryPoints).toContain("UserController.getUser");
    expect(snapshot.changeMap.callers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          caller: "UserController.getUser",
          callee: "UserService.getUser",
          confidence: "lexical",
        }),
        expect.objectContaining({
          caller: "UserService.updateUser",
          callee: "UserService.getUser",
          confidence: "lexical",
        }),
      ]),
    );
    expect(snapshot.changeMap.callees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          caller: "UserService.getUser",
          callee: "UserRepository.findById",
        }),
      ]),
    );
    expect(
      snapshot.changeMap.callees.filter(
        (call) => call.callee === "UserRepository.findById",
      ),
    ).toHaveLength(1);
    expect(snapshot.changeMap.callees).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ callee: expect.stringContaining("orElseThrow") }),
      ]),
    );
    expect(snapshot.changeMap.dependencies).toContainEqual({
      owner: "UserService.getUser",
      name: "userRepository",
      type: "UserRepository",
      injection: "constructor",
    });
    expect(snapshot.changeMap.sideEffects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "database_read" }),
        expect.objectContaining({ kind: "cache_read" }),
      ]),
    );
    expect(snapshot.changeMap.cacheInteractions).toEqual([
      "UserService.getUser @Cacheable",
    ]);
    expect(snapshot.changeMap.unknowns).toContainEqual(
      expect.stringContaining(
        "UserService.updateUser invokes UserService.getUser through same-class self-invocation",
      ),
    );
  });

  it("classifies a documentation-only staged change as low risk", async () => {
    const repository = await createRepository();
    await writeFile(join(repository, "README.md"), "# Baseline\n", "utf8");
    commitBaseline(repository);
    await writeFile(join(repository, "README.md"), "# Updated docs\n", "utf8");
    git(repository, ["add", "README.md"]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.javaChanges).toEqual([]);
    expect(snapshot.risk).toEqual({
      level: "low",
      reasons: ["Only documentation or plain-text files changed."],
      reasonCodes: ["documentation_only"],
    });
  });

  it("keeps generated logs in the Change Set but out of review concepts", async () => {
    const repository = await createRepository();
    const artifactDirectory = join(repository, ".playwright-mcp");
    await mkdir(artifactDirectory, { recursive: true });
    const logFile = join(artifactDirectory, "console-session.log");
    await writeFile(logFile, "baseline\n", "utf8");
    commitBaseline(repository);
    await writeFile(logFile, "[HMR] connected\nFast Refresh done\n", "utf8");
    git(repository, ["add", ".playwright-mcp/console-session.log"]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.changedFiles).toEqual([
      ".playwright-mcp/console-session.log",
    ]);
    expect(snapshot.sourceChanges).toEqual([]);
    expect(snapshot.risk).toEqual({
      level: "low",
      reasons: [
        "Only CruxCue settings, generated logs, or build artifacts changed.",
      ],
      reasonCodes: ["documentation_only"],
    });
  });

  it("keeps CruxCue settings in the Change Set but out of app questions", async () => {
    const repository = await createRepository();
    const policyFile = join(repository, ".cruxcue.yml");
    await writeFile(
      policyFile,
      "version: 1\nquestions:\n  mediumRisk: 1\n  highRisk: 2\n",
      "utf8",
    );
    commitBaseline(repository);
    await writeFile(
      policyFile,
      "version: 1\nquestions:\n  mediumRisk: 2\n  highRisk: 3\n",
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.changedFiles).toEqual([".cruxcue.yml"]);
    expect(snapshot.sourceChanges).toEqual([]);
    expect(snapshot.risk).toEqual({
      level: "low",
      reasons: [
        "Only CruxCue settings, generated logs, or build artifacts changed.",
      ],
      reasonCodes: ["documentation_only"],
    });
  });

  it("uses application source instead of CruxCue settings for mixed changes", async () => {
    const repository = await createRepository();
    await cp(resolve("fixtures/python-sample"), repository, { recursive: true });
    const policyFile = join(repository, ".cruxcue.yml");
    await writeFile(
      policyFile,
      "version: 1\nquestions:\n  mediumRisk: 1\n  highRisk: 2\n",
      "utf8",
    );
    commitBaseline(repository);
    git(repository, ["apply", "scenarios/add-bulk-discount.patch"]);
    await writeFile(
      policyFile,
      "version: 1\nquestions:\n  mediumRisk: 2\n  highRisk: 3\n",
      "utf8",
    );
    git(repository, [
      "add",
      ".cruxcue.yml",
      "cruxcue_sample/pricing.py",
    ]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.changedFiles).toContain(".cruxcue.yml");
    expect([...new Set(snapshot.sourceChanges.map((change) => change.file))]).toEqual([
      "cruxcue_sample/pricing.py",
    ]);
    expect(snapshot.risk.level).toBe("medium");
  });

  it("analyzes a Python function and discovers its pytest test through the universal fallback", async () => {
    const repository = await createRepository();
    await cp(resolve("fixtures/python-sample"), repository, { recursive: true });
    commitBaseline(repository);
    git(repository, ["apply", "scenarios/add-bulk-discount.patch"]);
    git(repository, ["add", "cruxcue_sample/pricing.py"]);

    const snapshot = await analyzeStagedChanges(repository);

    expect(snapshot.javaChanges).toEqual([]);
    expect(snapshot.sourceChanges.filter(change => change.revision !== "before" && !change.contextOnly)).toEqual([
      expect.objectContaining({
        file: "cruxcue_sample/pricing.py",
        language: "python",
        symbol: "calculate_total",
        symbolKind: "function",
        analyzer: "universal",
        confidence: "heuristic",
      }),
    ]);
    expect(snapshot.sourceChanges[0]?.source).toContain(
      'return subtotal * Decimal("0.90")',
    );
    expect(snapshot.relevantTests).toContainEqual({
      file: "tests/test_pricing.py",
      relatedClass: "calculate_total",
      reason: "Test references changed symbol calculate_total.",
    });
    expect(snapshot.risk).toEqual({
      level: "medium",
      reasons: ["Behavior changed in python source."],
      reasonCodes: ["behavioral_source_change"],
    });
    expect(snapshot.changeMap.rollbackLocations).toContain(
      "cruxcue_sample/pricing.py:1 calculate_total",
    );
    expect(snapshot.changeMap.unknowns).toContainEqual(
      expect.stringContaining("Universal hunk analysis"),
    );
  });

  it("excludes privacy-ignored paths from analysis and relevant tests", async () => {
    const repository = await createRepository();
    await cp(resolve("fixtures/spring-boot-sample"), repository, {
      recursive: true,
    });
    commitBaseline(repository);
    await writeFile(
      join(repository, ".cruxcue.yml"),
      'version: 1\nprivacy:\n  ignoredPaths: ["src/test/**"]\n',
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);
    git(repository, ["apply", "scenarios/add-user-cache.patch"]);
    git(repository, [
      "add",
      "src/main/java/dev/cruxcue/sample/user/UserService.java",
    ]);

    const snapshot = await analyzeStagedChanges(repository);
    expect(snapshot.javaChanges).toHaveLength(1);
    expect(snapshot.relevantTests).toEqual([]);
  });

  it("extracts interfaces, configuration keys, dependencies, calls, and destructive repository operations", async () => {
    const repository = await createRepository();
    const sourcePath = join(repository, "src/main/java/sample/CleanupService.java");
    await mkdir(join(repository, "src/main/java/sample"), { recursive: true });
    await writeFile(
      sourcePath,
      [
        "package sample;",
        "import org.springframework.stereotype.Service;",
        "@Service",
        "class CleanupService implements Runnable {",
        "  private final UserRepository userRepository;",
        "  private final Environment environment;",
        "  CleanupService(UserRepository userRepository, Environment environment) {",
        "    this.userRepository = userRepository;",
        "    this.environment = environment;",
        "  }",
        "  public void run() {}",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    commitBaseline(repository);
    await writeFile(
      sourcePath,
      [
        "package sample;",
        "import org.springframework.stereotype.Service;",
        "@Service",
        "class CleanupService implements Runnable {",
        "  private final UserRepository userRepository;",
        "  private final Environment environment;",
        "  CleanupService(UserRepository userRepository, Environment environment) {",
        "    this.userRepository = userRepository;",
        "    this.environment = environment;",
        "  }",
        "  public void run() {",
        '    environment.getProperty("users.cleanup.batch-size");',
        "    userRepository.deleteAll();",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    git(repository, ["add", "."]);

    const snapshot = await analyzeStagedChanges(repository);
    const change = snapshot.javaChanges[0];
    expect(change).toMatchObject({
      implementedInterfaces: ["Runnable"],
      configurationKeys: ["users.cleanup.batch-size"],
      injectedDependencies: [
        { name: "userRepository", type: "UserRepository", injection: "constructor" },
        { name: "environment", type: "Environment", injection: "constructor" },
      ],
      repositoryOperations: [
        { repository: "userRepository", method: "deleteAll", kind: "delete" },
      ],
    });
    expect(snapshot.risk).toEqual({
      level: "high",
      reasons: ["A destructive repository operation changed in CleanupService.run."],
      reasonCodes: ["destructive_operation"],
    });
  });

  it("applies configured high-risk path precedence with a stable reason code", async () => {
    const repository = await createRepository();
    await mkdir(join(repository, "src/audit"), { recursive: true });
    await writeFile(join(repository, "src/audit/rules.txt"), "baseline\n", "utf8");
    commitBaseline(repository);
    await writeFile(
      join(repository, ".cruxcue.yml"),
      'version: 1\nrisk:\n  highRiskPaths: ["src/audit/**"]\n',
      "utf8",
    );
    await writeFile(join(repository, "src/audit/rules.txt"), "changed\n", "utf8");
    git(repository, ["add", "."]);

    const snapshot = await analyzeStagedChanges(repository);
    expect(snapshot.risk).toEqual({
      level: "high",
      reasons: ["Known high-risk path changed: src/audit/rules.txt"],
      reasonCodes: ["high_risk_path"],
    });
  });
});
