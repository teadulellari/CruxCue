import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const providerIndex = process.argv.indexOf("--provider");
const provider = process.argv[providerIndex + 1];
if (!process.argv.includes("--confirm-send")) {
  throw new Error(
    "Live acceptance sends the checked-in synthetic fixture. Add --confirm-send to approve.",
  );
}
if (provider !== "codex" && provider !== "openrouter") {
  throw new Error("Use --provider codex or --provider openrouter.");
}

const repository = await mkdtemp(join(tmpdir(), "cruxcue-live-provider-"));
const executable = resolve(root, "packages/cli/dist/index.js");
const environment = {
  ...process.env,
  CRUXCUE_AI_PROVIDER: provider,
};

async function run(command, args, options = {}) {
  return execFileAsync(command, args, {
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 2_000_000,
    ...options,
  });
}

try {
  await cp(resolve(root, "fixtures/typescript-sample"), repository, {
    recursive: true,
  });
  await run("git", ["init", "-q", "--initial-branch=main"], { cwd: repository });
  await run("git", ["add", "."], { cwd: repository });
  await run(
    "git",
    [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=acceptance@cruxcue.invalid",
      "commit",
      "-qm",
      "fixture baseline",
    ],
    { cwd: repository },
  );
  await run("git", ["apply", "scenarios/add-bulk-discount.patch"], {
    cwd: repository,
  });
  await run("git", ["add", "src/pricing.ts"], { cwd: repository });

  const generated = JSON.parse(
    (
      await run(
        process.execPath,
        [executable, "generate-question", "--confirm-send", "--json"],
        { cwd: repository, env: environment },
      )
    ).stdout,
  );
  if (!Array.isArray(generated.questions) || generated.questions.length === 0) {
    throw new Error("The provider returned no questions.");
  }
  for (const question of generated.questions) {
    if (
      typeof question.question !== "string" ||
      question.question.trim().length === 0 ||
      !Array.isArray(question.evidence) ||
      question.evidence.length === 0
    ) {
      throw new Error("The provider returned an ungrounded or invalid question.");
    }
  }

  let evaluationOutput;
  try {
    evaluationOutput = (
      await run(
        process.execPath,
        [
          executable,
          "answer",
          "--confirm-send",
          "--answer",
          "The function rejects quantities below one by throwing, computes the normal unit-price subtotal for valid quantities, and applies a 10% discount only at ten or more. Tests should cover zero, nine, ten, and a normal quantity so the invalid-input and discount boundaries are explicit.",
          "--json",
        ],
        { cwd: repository, env: environment },
      )
    ).stdout;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      error.stdout.trim().startsWith("{")
    ) {
      evaluationOutput = error.stdout;
    } else {
      throw error;
    }
  }
  const evaluated = JSON.parse(evaluationOutput);
  if (
    typeof evaluated.evaluation?.feedback !== "string" ||
    typeof evaluated.evaluation.passed !== "boolean"
  ) {
    throw new Error("The provider returned an invalid answer evaluation.");
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        provider,
        fixture: "typescript-sample/add-bulk-discount",
        questionCount: generated.questions.length,
        groundedQuestions: true,
        evaluationReturned: true,
        evaluationPassed: evaluated.evaluation.passed,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await rm(repository, { recursive: true, force: true });
}
