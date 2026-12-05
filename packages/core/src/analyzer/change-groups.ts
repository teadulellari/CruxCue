import { createHash } from "node:crypto";
import { posix } from "node:path";

import type { StagedAnalysisSnapshot } from "../domain/schemas";

export interface ChangeSetGroupSuggestion {
  readonly id: `sha256:${string}`;
  readonly title: string;
  readonly files: readonly string[];
  readonly reason: string;
}

function moduleKey(file: string): string {
  const parts = file.split("/");
  if (["apps", "packages", "services"].includes(parts[0] ?? "") && parts[1]) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (parts[0] === "src" && parts[1]) return `src/${parts[1]}`;
  return parts[0] || ".";
}

function suggestionId(files: readonly string[]): `sha256:${string}` {
  return `sha256:${createHash("sha256").update([...files].sort().join("\0")).digest("hex")}`;
}

export function suggestChangeSetGroups(
  analysis: StagedAnalysisSnapshot,
): readonly ChangeSetGroupSuggestion[] {
  const files = [...analysis.changedFiles];
  if (files.length < 2) return [];
  const neighbors = new Map(files.map((file) => [file, new Set<string>()]));
  const connect = (left: string, right: string): void => {
    if (left === right || !neighbors.has(left) || !neighbors.has(right)) return;
    neighbors.get(left)!.add(right);
    neighbors.get(right)!.add(left);
  };

  for (let left = 0; left < files.length; left += 1) {
    for (let right = left + 1; right < files.length; right += 1) {
      if (moduleKey(files[left]!) === moduleKey(files[right]!)) {
        connect(files[left]!, files[right]!);
      }
    }
  }
  for (const caller of analysis.changeMap.callers) {
    const callee = analysis.javaChanges.find(
      (change) => `${change.className}.${change.symbolName}` === caller.callee,
    );
    if (callee !== undefined) connect(caller.file, callee.file);
  }
  for (const test of analysis.relevantTests) {
    const source = analysis.sourceChanges.find(
      (change) =>
        test.reason.includes(change.symbol ?? "\0") ||
        test.reason.includes(posix.basename(change.file)),
    );
    if (source !== undefined) connect(test.file, source.file);
  }

  const visited = new Set<string>();
  const components: string[][] = [];
  for (const file of files) {
    if (visited.has(file)) continue;
    const component: string[] = [];
    const pending = [file];
    visited.add(file);
    while (pending.length > 0) {
      const current = pending.pop()!;
      component.push(current);
      for (const neighbor of neighbors.get(current) ?? []) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        pending.push(neighbor);
      }
    }
    components.push(component.sort());
  }
  if (components.length < 2) return [];
  return components
    .sort((left, right) => right.length - left.length || left[0]!.localeCompare(right[0]!))
    .map((component) => {
      const key = moduleKey(component[0]!);
      return {
        id: suggestionId(component),
        title: `${key} behavior`,
        files: component,
        reason: `${component.length} changed file${component.length === 1 ? "" : "s"} connected by module, runtime, or validation evidence.`,
      };
    });
}
