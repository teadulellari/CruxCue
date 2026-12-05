import * as vscode from "vscode";
import { resolveRepositoryRoot, resolveSelectedRepository } from "@cruxcue/core";

let selectedRoot: string | undefined;
export function selectedRepository(): string | undefined { return selectedRoot; }
export function setSelectedRepository(root: string | undefined): void { selectedRoot = root; }

export async function workspaceRepositories(): Promise<string[]> {
  const directories = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const git = vscode.extensions.getExtension<{ getAPI(version: number): {
    repositories: readonly { rootUri: vscode.Uri }[];
  } }>("vscode.git");
  if (git !== undefined) {
    const api = (await git.activate()).getAPI(1);
    directories.push(...api.repositories.map((repo) => repo.rootUri.fsPath));
  }
  const resolved = await Promise.all(directories.map(async (directory) => {
    try { return await resolveRepositoryRoot(directory); } catch { return undefined; }
  }));
  return [...new Set(resolved.filter((root): root is string => root !== undefined))].sort();
}

export async function chooseRepository(files?: readonly string[]): Promise<string | undefined> {
  if (files !== undefined) return await resolveSelectedRepository(files);
  const roots = await workspaceRepositories();
  if (roots.length === 1) return roots[0];
  if (roots.length === 0) {
    await vscode.window.showWarningMessage("Open a Git repository first.");
    return undefined;
  }
  return await vscode.window.showQuickPick(roots, {
    title: "Choose the repository CruxCue will review",
    placeHolder: "The review stays bound to this repository until you switch it.",
  });
}

export function repositoryConfiguration(root = selectedRoot): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("cruxcue", root === undefined ? undefined : vscode.Uri.file(root));
}
