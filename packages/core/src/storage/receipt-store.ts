import {
  mkdir,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";

import {
  VerificationReceiptSchema,
  type VerificationReceipt,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const RECEIPT_RECORD_TYPE = "verification-receipt";
const RECEIPT_HISTORY_RECORD_TYPE = "verification-receipt-history";

export class VerificationReceiptNotFoundError extends Error {
  constructor() {
    super("No CruxCue verification receipt was found for this worktree.");
    this.name = "VerificationReceiptNotFoundError";
  }
}

async function receiptPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/receipt.json",
    ],
    { cwd: workingDirectory },
  );
}

async function receiptHistoryDirectory(
  workingDirectory: string,
): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "receipts");
}

export async function saveVerificationReceipt(
  workingDirectory: string,
  receipt: VerificationReceipt,
): Promise<void> {
  const validated = VerificationReceiptSchema.parse(receipt);
  const destination = await receiptPath(workingDirectory);
  await writeVersionedJson(destination, RECEIPT_RECORD_TYPE, validated);
  const historyDirectory = await receiptHistoryDirectory(workingDirectory);
  await mkdir(historyDirectory, { recursive: true, mode: 0o700 });
  await writeVersionedJson(
    join(
      historyDirectory,
      `${validated.createdAt.replaceAll(":", "-")}-${validated.questionSetId}.json`,
    ),
    RECEIPT_HISTORY_RECORD_TYPE,
    validated,
  );
}

export async function loadVerificationReceipt(
  workingDirectory: string,
): Promise<VerificationReceipt> {
  const source = await receiptPath(workingDirectory);
  try {
    return await readVersionedJson(
      source,
      RECEIPT_RECORD_TYPE,
      VerificationReceiptSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") throw new VerificationReceiptNotFoundError();
    throw new Error("The stored CruxCue verification receipt is invalid.", {
      cause: error,
    });
  }
}

export async function listVerificationReceipts(
  workingDirectory: string,
): Promise<readonly VerificationReceipt[]> {
  const directory = await receiptHistoryDirectory(workingDirectory);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") {
      try {
        return [await loadVerificationReceipt(workingDirectory)];
      } catch (currentError) {
        if (currentError instanceof VerificationReceiptNotFoundError) return [];
        throw currentError;
      }
    }
    throw error;
  }
  const receipts = await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .sort()
      .map(async (entry) =>
        await readVersionedJson(
          join(directory, entry),
          RECEIPT_HISTORY_RECORD_TYPE,
          VerificationReceiptSchema,
        ),
      ),
  );
  try {
    const current = await loadVerificationReceipt(workingDirectory);
    if (
      !receipts.some(
        (receipt) => receipt.questionSetId === current.questionSetId,
      )
    ) {
      return [...receipts, current];
    }
  } catch (error) {
    if (!(error instanceof VerificationReceiptNotFoundError)) throw error;
  }
  return receipts;
}
