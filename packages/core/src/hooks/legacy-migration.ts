import { chmod, lstat, readFile, rename, unlink } from "node:fs/promises";
import { writePrivateFileAtomically } from "../storage/versioned-json-store";

async function content(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new Error(`Cannot migrate a non-regular hook automatically: ${path}`);
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Called under the hook lock. Only recognized managed wrappers are replaced. */
export async function migrateLegacyHook(hookPath: string, marker: string): Promise<() => Promise<void>> {
  const legacyMarker = marker.replace("CRUXCUE", "VIBECHECK");
  const managed = (value: string | undefined, expected: string) => value?.split(/\r?\n/).includes(expected) ?? false;
  // Existing third-party symlinks are preserved by the normal installer.
  let current: string | undefined;
  try { current = await readFile(hookPath, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (!managed(current, legacyMarker) && !managed(current, marker)) return async () => {};
  const backup = `${hookPath}.cruxcue-original`;
  const legacyBackup = `${hookPath}.vibecheck-original`;
  // Preflight all conflicts before changing any hook or backup.
  if (managed(current, marker)) {
    let backupText: string | undefined;
    try { backupText = await readFile(backup, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (!managed(backupText, legacyMarker)) return async () => {};
  }
  const previous = await content(backup);
  const original = await content(legacyBackup);
  const nestedLegacy = managed(previous, legacyMarker);
  if (managed(current, legacyMarker) && previous !== undefined) {
    throw new Error(`Conflicting hook backups; migration left them unchanged: ${backup}`);
  }
  if (original !== undefined && previous !== undefined && !nestedLegacy) {
    throw new Error(`Conflicting hook backups; migration left them unchanged: ${legacyBackup}`);
  }
  if (managed(original, legacyMarker) || managed(original, marker)) {
    throw new Error(`Nested managed hook requires manual recovery: ${legacyBackup}`);
  }
  const paths = [hookPath, backup, legacyBackup];
  const snapshots = await Promise.all(paths.map(async (path) => {
    const text = await content(path);
    return { path, text, mode: text === undefined ? undefined : (await lstat(path)).mode };
  }));
  const rollback = async (): Promise<void> => {
    for (const saved of snapshots) {
      if (saved.text === undefined) {
        try { await unlink(saved.path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      } else {
        await writePrivateFileAtomically(saved.path, saved.text);
        await chmod(saved.path, saved.mode!);
      }
    }
  };
  try {
    if (managed(current, legacyMarker)) {
      await writePrivateFileAtomically(hookPath, current!.replace(legacyMarker, marker).replaceAll(".vibecheck-original", ".cruxcue-original"));
      await chmod(hookPath, snapshots[0]!.mode!);
    }
    if (nestedLegacy) {
      if (original === undefined) await unlink(backup);
      else await rename(legacyBackup, backup);
    } else if (original !== undefined) {
      await rename(legacyBackup, backup);
    }
  } catch (error) {
    await rollback();
    throw error;
  }
  return rollback;
}
