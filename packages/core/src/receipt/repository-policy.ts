import { constants } from "node:fs";
import { join, posix } from "node:path";
import { copyFile, open, readFile } from "node:fs/promises";

import { parseDocument } from "yaml";
import { z } from "zod";

import { GitCommandError, runGit } from "../git/git-command";
import type { GitEnvironment } from "../git/git-command";
import {
  computePolicyHash,
  DEFAULT_ENFORCEMENT_POLICY,
  EnforcementPolicySchema,
  type EnforcementPolicy,
} from "./policy";

export const REPOSITORY_POLICY_FILE = ".cruxcue.yml";
export const CRUXCUE_IGNORE_FILE = ".cruxcueignore";

const DEFAULT_PRIVACY_IGNORES = [
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
] as const;

const IgnorePatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .superRefine((pattern, context) => {
    if (pattern.includes("\\")) {
      context.addIssue({
        code: "custom",
        message: "Use forward slashes in ignored path patterns.",
      });
    }
    if (posix.isAbsolute(pattern) || pattern.split("/").includes("..")) {
      context.addIssue({
        code: "custom",
        message: "Ignored paths must be repository-relative and cannot contain '..'.",
      });
    }
    if (pattern.startsWith("!")) {
      context.addIssue({
        code: "custom",
        message: "Negated ignore patterns are not supported yet.",
      });
    }
  });

const HighRiskPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .superRefine((pattern, context) => {
    if (pattern.includes("\\")) {
      context.addIssue({
        code: "custom",
        message: "Use forward slashes in high-risk path patterns.",
      });
    }
    if (posix.isAbsolute(pattern) || pattern.split("/").includes("..")) {
      context.addIssue({
        code: "custom",
        message:
          "High-risk paths must be repository-relative and cannot contain '..'.",
      });
    }
    if (pattern.startsWith("!")) {
      context.addIssue({
        code: "custom",
        message: "Negated high-risk patterns are not supported.",
      });
    }
  });

const RepositoryPolicyFileSchema = z
  .object({
    version: z.literal(1),
    enforcement: z
      .object({
        requiredBlockingQuestions: z.literal(1).optional(),
        requireAllBlockingQuestionsPassed: z.boolean().optional(),
        requireCriticalQuestionsPassed: z.boolean().optional(),
        receiptTtlMinutes: z.number().int().min(1).max(10_080).optional(),
      })
      .strict()
      .optional(),
    privacy: z
      .object({
        ignoredPaths: z.array(IgnorePatternSchema).max(200).optional(),
      })
      .strict()
      .optional(),
    questions: z
      .object({
        lowRisk: z.number().int().min(0).max(1).optional(),
        mediumRisk: z.number().int().min(1).max(2).optional(),
        highRisk: z.number().int().min(2).max(3).optional(),
      })
      .strict()
      .optional(),
    pushGate: z
      .object({
        enabled: z.boolean().optional(),
        requireBranchSummaryForHighRisk: z.boolean().optional(),
      })
      .strict()
      .optional(),
    risk: z
      .object({
        highRiskPaths: z.array(HighRiskPatternSchema).max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface RepositoryPolicy {
  readonly source: "default" | "repository";
  readonly configPath: string;
  readonly enforcement: EnforcementPolicy;
  readonly policyHash: string;
  readonly ignoredPaths: readonly string[];
}

export interface InitializeRepositoryPolicyResult {
  readonly configPath: string;
  readonly created: boolean;
}

const DEFAULT_REPOSITORY_POLICY_TEMPLATE = `version: 1
enforcement:
  receiptTtlMinutes: 1440
  requiredBlockingQuestions: 1
  requireAllBlockingQuestionsPassed: true
  requireCriticalQuestionsPassed: true
privacy:
  ignoredPaths:
    - "**/target/**"
risk:
  highRiskPaths: []
questions:
  lowRisk: 0
  mediumRisk: 1
  highRisk: 2
pushGate:
  enabled: true
  requireBranchSummaryForHighRisk: false
`;

export class RepositoryPolicyError extends Error {
  readonly configPath: string;

  constructor(configPath: string, detail: string) {
    super(`Invalid ${configPath}: ${detail}`);
    this.name = "RepositoryPolicyError";
    this.configPath = configPath;
  }
}

function validationMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const field = issue.path.length === 0 ? "configuration" : issue.path.join(".");
      return `${field}: ${issue.message}`;
    })
    .join("; ");
}

function effectivePolicy(
  configPath: string,
  source: RepositoryPolicy["source"],
  candidate: unknown,
  repositoryIgnorePatterns: readonly string[] = [],
): RepositoryPolicy {
  try {
    const config = RepositoryPolicyFileSchema.parse(candidate);
    const enforcement = EnforcementPolicySchema.parse({
      ...DEFAULT_ENFORCEMENT_POLICY,
      ...config.enforcement,
      highRiskPaths: [
        ...new Set([
          ...DEFAULT_ENFORCEMENT_POLICY.highRiskPaths,
          ...(config.risk?.highRiskPaths ?? []),
        ]),
      ].sort(),
      lowRiskBlockingQuestions:
        config.questions?.lowRisk ??
        DEFAULT_ENFORCEMENT_POLICY.lowRiskBlockingQuestions,
      mediumRiskBlockingQuestions:
        config.questions?.mediumRisk ??
        DEFAULT_ENFORCEMENT_POLICY.mediumRiskBlockingQuestions,
      highRiskBlockingQuestions:
        config.questions?.highRisk ??
        DEFAULT_ENFORCEMENT_POLICY.highRiskBlockingQuestions,
      pushGateEnabled:
        config.pushGate?.enabled ?? DEFAULT_ENFORCEMENT_POLICY.pushGateEnabled,
      requireBranchSummaryForHighRisk:
        config.pushGate?.requireBranchSummaryForHighRisk ??
        DEFAULT_ENFORCEMENT_POLICY.requireBranchSummaryForHighRisk,
    });
    const ignoredPaths = [
      ...DEFAULT_PRIVACY_IGNORES,
      ...repositoryIgnorePatterns,
      ...(config.privacy?.ignoredPaths ?? []),
    ].filter((pattern, index, patterns) => patterns.indexOf(pattern) === index);
    return {
      source,
      configPath,
      enforcement,
      policyHash: computePolicyHash(enforcement),
      ignoredPaths,
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new RepositoryPolicyError(configPath, validationMessage(error));
    }
    throw error;
  }
}

function parseIgnoreFile(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

async function readOptionalIgnoreFile(path: string): Promise<string[]> {
  try {
    return parseIgnoreFile(await readFile(path, "utf8"));
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return [];
    throw error;
  }
}

export async function loadRepositoryPolicy(
  workingDirectory: string,
  options: { readonly environment?: GitEnvironment } = {},
): Promise<RepositoryPolicy> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
    environment: options.environment,
  });
  let configPath = join(repositoryRoot, REPOSITORY_POLICY_FILE);
  const repositoryIgnorePatterns = [
    ...(await readOptionalIgnoreFile(join(repositoryRoot, ".gitignore"))),
    ...(await readOptionalIgnoreFile(join(repositoryRoot, ".vibecheckignore"))),
    ...(await readOptionalIgnoreFile(join(repositoryRoot, CRUXCUE_IGNORE_FILE))),
  ];
  let content: string | undefined;
  for (const filename of [REPOSITORY_POLICY_FILE, ".vibecheck.yml"]) {
    try {
      await runGit(["ls-files", "--cached", "--error-unmatch", "--", filename], { cwd: repositoryRoot, environment: options.environment });
      content = await runGit(["show", `:${filename}`], { cwd: repositoryRoot, environment: options.environment, trimOutput: false });
      configPath = join(repositoryRoot, filename);
      break;
    } catch (error) {
      if (!(error instanceof GitCommandError && error.exitCode === 1)) throw error;
    }
  }
  if (content === undefined) return effectivePolicy(configPath, "default", { version: 1 }, repositoryIgnorePatterns);

  const document = parseDocument(content, {
    prettyErrors: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    throw new RepositoryPolicyError(
      configPath,
      document.errors.map((error) => error.message).join("; "),
    );
  }

  let candidate: unknown;
  try {
    candidate = document.toJS({ maxAliasCount: 0 });
  } catch (error) {
    throw new RepositoryPolicyError(
      configPath,
      error instanceof Error ? error.message : String(error),
    );
  }
  return effectivePolicy(
    configPath,
    "repository",
    candidate,
    repositoryIgnorePatterns,
  );
}

export async function initializeRepositoryPolicyFile(
  workingDirectory: string,
): Promise<InitializeRepositoryPolicyResult> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const configPath = join(repositoryRoot, REPOSITORY_POLICY_FILE);
  let copiedConfiguration = false;
  // Copy without overwriting. Keep the indexed legacy policy effective until the
  // developer stages the new names; never silently reset enforcement/privacy.
  for (const [oldName, newName] of [[".vibecheck.yml", REPOSITORY_POLICY_FILE], [".vibecheckignore", CRUXCUE_IGNORE_FILE]]) {
    try {
      await copyFile(join(repositoryRoot, oldName!), join(repositoryRoot, newName!), constants.COPYFILE_EXCL);
      if (newName === REPOSITORY_POLICY_FILE) copiedConfiguration = true;
    }
    catch (error) {
      if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  let handle;
  try {
    handle = await open(configPath, "wx", 0o644);
    await handle.writeFile(DEFAULT_REPOSITORY_POLICY_TEMPLATE, "utf8");
    await handle.sync();
    return { configPath, created: true };
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "EEXIST") return { configPath, created: copiedConfiguration };
    throw error;
  } finally {
    await handle?.close();
  }
}

export function isIgnoredRepositoryPath(
  file: string,
  ignoredPaths: readonly string[],
): boolean {
  let ignored = false;
  for (const rawPattern of ignoredPaths) {
    const negated = rawPattern.startsWith("!");
    const original = negated ? rawPattern.slice(1) : rawPattern;
    if (original.length === 0) continue;
    const rootAnchored = original.startsWith("/");
    const withoutRoot = rootAnchored ? original.slice(1) : original;
    const directoryPattern = withoutRoot.endsWith("/");
    const matchBase = directoryPattern
      ? withoutRoot.slice(0, -1)
      : withoutRoot;
    const normalized = directoryPattern
      ? `${matchBase}/**`
      : withoutRoot;
    const candidates =
      rootAnchored || matchBase.includes("/")
        ? [normalized]
        : [normalized, `**/${normalized}`];
    if (
      candidates.some(
        (pattern) =>
          posix.matchesGlob(file, pattern) ||
          (directoryPattern &&
            (file === matchBase || file.endsWith(`/${matchBase}`))),
      )
    ) {
      ignored = !negated;
    }
  }
  return ignored;
}
