const assert = require("node:assert/strict");
const vscode = require("vscode");

const extensionId = "teatosun.cruxcue";

async function run() {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, `${extensionId} must be discoverable in the extension host`);
  assert.equal(
    extension.packageJSON.capabilities?.untrustedWorkspaces?.supported,
    false,
    "the packaged extension must remain disabled for untrusted workspaces",
  );

  await extension.activate();
  assert.equal(extension.isActive, true, "the extension must activate successfully");

  const contributedCommands = extension.packageJSON.contributes.commands.map(
    ({ command }) => command,
  );
  const registeredCommands = new Set(await vscode.commands.getCommands(true));
  for (const command of contributedCommands) {
    assert.ok(
      registeredCommands.has(command),
      `contributed command ${command} must be registered after activation`,
    );
  }

  assert.equal(vscode.workspace.workspaceFolders?.length, 2);
  assert.equal(vscode.workspace.isTrusted, true);

  await vscode.commands.executeCommand(
    "cruxcue.stopPreparation",
  );
  const second = vscode.workspace.workspaceFolders[1].uri;
  await vscode.commands.executeCommand("cruxcue.selectRepository", second);
  await vscode.commands.executeCommand(
    "cruxcue.openWorkflow",
  );

  const panel = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find((tab) => tab.label.includes("CruxCue"));
  assert.ok(panel, "the critical workflow command must open the CruxCue panel");
  assert.ok(panel.label.includes("second-repository"), "review must target the chosen second repository");
  await vscode.commands.executeCommand("cruxcue.selectRepository", vscode.workspace.workspaceFolders[0].uri);
  assert.ok(!vscode.window.tabGroups.all.flatMap(group => group.tabs).some(tab => tab.label.includes("second-repository")), "switching repository must dispose the old review");
}

module.exports = { run };
