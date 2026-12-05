import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  diagnoseLocalStateFailure,
  LocalStateCorruptionError,
  LocalStateLockTimeoutError,
  readVersionedJson,
  withLocalStateLock,
  writeVersionedJson,
} from "./versioned-json-store";

const temporaryDirectories: string[] = [];
const TestRecordSchema = z.object({ value: z.number().int() }).strict();

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("versioned JSON storage", () => {
  it("migrates a legacy record into a checksummed private envelope", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cruxcue-storage-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "record.json");
    await writeFile(path, '{"value":7}\n', "utf8");

    await expect(
      readVersionedJson(path, "test-record", TestRecordSchema),
    ).resolves.toEqual({ value: 7 });

    const stored = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    expect(stored).toMatchObject({
      storageVersion: 1,
      recordType: "test-record",
      payload: { value: 7 },
    });
    expect(stored.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    // Windows permissions are inherited ACLs, not POSIX group/other mode bits.
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("serializes concurrent writers without exposing a partial record", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cruxcue-storage-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "record.json");

    await Promise.all(
      Array.from({ length: 12 }, (_, value) =>
        writeVersionedJson(path, "test-record", { value }),
      ),
    );
    const stored = await readVersionedJson(
      path,
      "test-record",
      TestRecordSchema,
    );
    expect(stored.value).toBeGreaterThanOrEqual(0);
    expect(stored.value).toBeLessThan(12);
    expect((await readdir(directory)).some((name) => name.endsWith(".lock"))).toBe(
      false,
    );
  });

  it("quarantines a record whose payload no longer matches its checksum", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cruxcue-storage-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "record.json");
    await writeVersionedJson(path, "test-record", { value: 1 });
    const stored = (await readFile(path, "utf8")).replace(
      '"value": 1',
      '"value": 2',
    );
    await writeFile(path, stored, "utf8");

    await expect(
      readVersionedJson(path, "test-record", TestRecordSchema),
    ).rejects.toBeInstanceOf(LocalStateCorruptionError);
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await readdir(directory)).some((name) =>
        name.startsWith("record.json.corrupt-"),
      ),
    ).toBe(true);
  });

  it("recovers a stale lock left by an interrupted process", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cruxcue-storage-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "record.json");
    const lockPath = `${path}.lock`;
    await writeFile(lockPath, "stale\n", "utf8");
    const staleTime = new Date(Date.now() - 60_000);
    await utimes(lockPath, staleTime, staleTime);

    await expect(
      withLocalStateLock(path, async () => "recovered", {
        staleAfterMs: 1_000,
      }),
    ).resolves.toBe("recovered");
    await expect(stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("distinguishes corruption, lock contention, and permissions", () => {
    const corrupt = diagnoseLocalStateFailure(
      new Error("Stored record is invalid.", {
        cause: new LocalStateCorruptionError(
          "/repo/.git/cruxcue/receipt.json",
          "/repo/.git/cruxcue/receipt.json.corrupt-example",
        ),
      }),
    );
    expect(corrupt).toMatchObject({
      kind: "corrupt",
      recovery: expect.stringContaining("was quarantined"),
    });

    expect(
      diagnoseLocalStateFailure(
        new LocalStateLockTimeoutError(
          "/repo/.git/cruxcue/receipt.json.lock",
        ),
      ),
    ).toMatchObject({
      kind: "locked",
      recovery: expect.stringContaining("other CruxCue process"),
    });

    const permissionError = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
      path: "/repo/.git/cruxcue/active-check.json.lock",
    });
    const permission = diagnoseLocalStateFailure(
      new Error("The active record is invalid.", { cause: permissionError }),
    );
    expect(permission).toMatchObject({
      kind: "permission",
      message: expect.stringContaining("EPERM"),
      recovery: expect.stringContaining("No record was quarantined"),
    });
    expect(permission.recovery).not.toContain("corrupt");
  });
});
