import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import vm from "node:vm";

const root = resolve(import.meta.dirname, "..");
const extensionRequire = createRequire(
  join(root, "packages/vscode-extension/package.json"),
);
const { transform } = extensionRequire("esbuild");
const required = [
  "packages/core/dist/index.js",
  "packages/core/dist/workflow.js",
  "packages/cli/dist/index.js",
  "packages/vscode-extension/dist/extension.js",
  "packages/vscode-extension/dist/assets/web-tree-sitter.wasm",
  "packages/vscode-extension/dist/assets/tree-sitter-java.wasm",
  "packages/vscode-extension/media/workflow.png",
  "packages/vscode-extension/media/provider-settings.png",
];

await Promise.all(required.map(async (file) => await access(join(root, file))));
const cli = await readFile(join(root, "packages/cli/dist/index.js"), "utf8");
if (!cli.startsWith("#!/usr/bin/env node")) {
  throw new Error("The packaged CLI is missing its portable Node launcher.");
}
const extensionManifest = JSON.parse(
  await readFile(join(root, "packages/vscode-extension/package.json"), "utf8"),
);
const extensionMessages = JSON.parse(
  await readFile(
    join(root, "packages/vscode-extension/package.nls.json"),
    "utf8",
  ),
);
const extensionBundle = await readFile(
  join(root, "packages/vscode-extension/dist/extension.js"),
  "utf8",
);
const extensionReadme = await readFile(
  join(root, "packages/vscode-extension/README.md"),
  "utf8",
);
const releaseWorkflow = await readFile(
  join(root, ".github/workflows/release.yml"),
  "utf8",
);
const icon = await readFile(
  join(root, "packages/vscode-extension/media/icon.png"),
);
const versionedManifests = await Promise.all(
  [
    "package.json",
    "packages/core/package.json",
    "packages/cli/package.json",
  ].map(async (file) => ({
    file,
    manifest: JSON.parse(await readFile(join(root, file), "utf8")),
  })),
);
const coreProduct = extensionRequire(
  join(root, "packages/core/dist/product.js"),
).PRODUCT_INFO;
for (const { file, manifest } of versionedManifests) {
  if (manifest.version !== extensionManifest.version) {
    throw new Error(
      `${file} version ${String(manifest.version)} does not match extension version ${String(extensionManifest.version)}.`,
    );
  }
}
if (coreProduct.version !== extensionManifest.version) {
  throw new Error(
    `Runtime version ${String(coreProduct.version)} does not match extension version ${String(extensionManifest.version)}.`,
  );
}
if (
  extensionManifest.publisher !== "teatosun" ||
  extensionManifest.name !== "cruxcue"
) {
  throw new Error(
    "The extension identity must remain teatosun.cruxcue.",
  );
}
if (
  !extensionManifest.contributes.commands.every(({ command }) =>
    command.startsWith("cruxcue."),
  ) ||
  !Object.keys(extensionManifest.contributes.configuration.properties).every(
    (key) => key.startsWith("cruxcue."),
  )
) {
  throw new Error("The extension still exposes a legacy command or setting ID.");
}
const cliManifest = versionedManifests.find(({ file }) => file === "packages/cli/package.json").manifest;
const coreManifest = versionedManifests.find(({ file }) => file === "packages/core/package.json").manifest;
if (
  cliManifest.name !== "cruxcue" ||
  JSON.stringify(cliManifest.bin) !== JSON.stringify({ cruxcue: "dist/index.js" }) ||
  coreManifest.name !== "@cruxcue/core" ||
  !extensionReadme.includes("npm install --global cruxcue") ||
  !cli.includes("CRUXCUE_AI_PROVIDER") ||
  !extensionBundle.includes(".cruxcue.yml")
) {
  throw new Error("CLI, core, configuration, and documentation must use the CruxCue identity.");
}
if (
  extensionManifest.repository?.url !==
    "https://github.com/teadulellari/CruxCue.git" ||
  extensionManifest.homepage !==
    "https://github.com/teadulellari/CruxCue#readme" ||
  extensionManifest.bugs?.url !==
    "https://github.com/teadulellari/CruxCue/issues"
) {
  throw new Error("The extension is missing repository and support links.");
}
if (!releaseWorkflow.includes("cruxcue-*.vsix")) {
  throw new Error("The release workflow does not collect the CruxCue VSIX.");
}
if (
  icon.readUInt32BE(0) !== 0x89504e47 ||
  icon.readUInt32BE(16) !== 256 ||
  icon.readUInt32BE(20) !== 256
) {
  throw new Error("The Marketplace icon must be a 256 x 256 PNG.");
}
if (extensionManifest.main !== "./dist/extension.js") {
  throw new Error("The VS Code extension manifest does not target the bundle.");
}
if (extensionManifest.license !== "SEE LICENSE IN LICENSE") {
  throw new Error("The VS Code extension must point to its packaged license.");
}
if (
  extensionManifest.icon !== "media/icon.png" ||
  extensionManifest.pricing !== "Free" ||
  extensionManifest.preview !== true
) {
  throw new Error("The VS Code extension is missing Marketplace metadata.");
}
if (
  extensionManifest.capabilities?.untrustedWorkspaces?.supported !== false ||
  extensionManifest.capabilities.untrustedWorkspaces.description !==
    "%cruxcue.untrustedWorkspaces.description%"
) {
  throw new Error(
    "The VS Code extension must remain disabled in untrusted workspaces with a localized explanation.",
  );
}
if (
  typeof extensionMessages["cruxcue.untrustedWorkspaces.description"] !==
    "string" ||
  extensionMessages["cruxcue.untrustedWorkspaces.description"].trim()
    .length === 0
) {
  throw new Error("The Workspace Trust explanation is missing.");
}

const workflowPanelSource = await readFile(
  join(root, "packages/vscode-extension/src/workflow-panel.ts"),
  "utf8",
);
const focusedWebviewStart = workflowPanelSource.indexOf(
  "function focusedWebviewHtml(",
);
if (focusedWebviewStart < 0) {
  throw new Error("The focused CruxCue webview renderer is missing.");
}
const focusedWebviewModule = await transform(
  workflowPanelSource.slice(focusedWebviewStart),
  {
    loader: "ts",
    format: "esm",
    target: "es2022",
  },
);
const renderer = await import(
  `data:text/javascript;base64,${Buffer.from(
    `${focusedWebviewModule.code}\nexport { focusedWebviewHtml };`,
  ).toString("base64")}`
);
const focusedWebview = renderer.focusedWebviewHtml("smoke-nonce");
const webviewScripts = [...focusedWebview.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
if (webviewScripts.length === 0) {
  throw new Error("The focused CruxCue webview has no client script.");
}
for (const [index, match] of webviewScripts.entries()) {
  new vm.Script(match[1], { filename: `cruxcue-webview-${index + 1}.js` });
}

// Exercise the generated client code for the staged-only state reported during
// manual quality testing. No context means no privacy prompt or commit action.
const elements = Object.fromEntries(["app", "actionbar", "status"].map(id => [id, { innerHTML: "", querySelectorAll: () => [] }]));
const webviewRuntime = vm.createContext({
  acquireVsCodeApi: () => ({ postMessage() {} }),
  document: { getElementById: id => elements[id] ?? null, addEventListener() {} },
  window: { addEventListener() {} },
  setTimeout, clearTimeout,
});
for (const match of webviewScripts) new vm.Script(match[1]).runInContext(webviewRuntime);
webviewRuntime.probe = {
  analysis: { changedFiles: [], identity: { repositoryRoot: "/fixture", branch: "main" }, risk: { level: "low" } },
  selectedPathCount: null, unstagedFileCount: 0, ignoredStagedFileCount: 1,
  context: null, contextConsentRequired: true, hasApiKey: true, gateState: "not_required",
};
new vm.Script("setStatus(probe); app.innerHTML = changeSummary(probe) + setup(probe); actionbar.innerHTML = renderAction(probe);").runInContext(webviewRuntime);
if (!elements.status.innerHTML.includes("No unstaged changes") ||
    elements.status.innerHTML.includes("Privacy decision") ||
    !elements.app.innerHTML.includes("Unstage Changes") ||
    !elements.app.innerHTML.includes("No changes to assess") ||
    elements.actionbar.innerHTML.includes("commit-reviewed") ||
    !elements.actionbar.innerHTML.includes('data-action="refresh"')) {
  throw new Error("The staged-only empty view must explain unstaging without requesting privacy consent or offering a commit.");
}
webviewRuntime.probe = { ...webviewRuntime.probe, gateState: "missing", analysis: { ...webviewRuntime.probe.analysis, changedFiles: ["payment.ts"] }, context: { provider: "fake" } };
new vm.Script("setStatus(probe);").runInContext(webviewRuntime);
if (!elements.status.innerHTML.includes("Privacy decision needed")) throw new Error("A real payload still needs its privacy decision.");

webviewRuntime.probe = { ...webviewRuntime.probe, contextConsentRequired: false, busy: null, error: "Evidence index 160 is outside the captured context." };
new vm.Script("setStatus(probe); actionbar.innerHTML = renderAction(probe);").runInContext(webviewRuntime);
if (!elements.status.innerHTML.includes("Question preparation failed") ||
    !elements.actionbar.innerHTML.includes('data-action="retry-questions"') ||
    elements.actionbar.innerHTML.includes("approve-payload") ||
    elements.actionbar.innerHTML.includes("Preparing questions")) {
  throw new Error("A failed approved request must show an explicit retry, without asking for consent or suggesting automatic generation.");
}

webviewRuntime.probe = { ...webviewRuntime.probe, error: null, busy: "Preparing questions", preparationDetail: "Checking question quality · 12s" };
new vm.Script("actionbar.innerHTML = renderAction(probe);").runInContext(webviewRuntime);
if (!elements.actionbar.innerHTML.includes("Checking question quality · 12s") ||
    !elements.actionbar.innerHTML.includes('data-action="stop-preparation"')) {
  throw new Error("Stage progress must remain visible and preparation must stay cancellable.");
}

const vsixPath = join(
  root,
  "packages/vscode-extension",
  `${extensionManifest.name}-${extensionManifest.version}.vsix`,
);
try {
  const vsix = await readFile(vsixPath);
  if (
    vsix.readUInt32LE(0) !== 0x04034b50 ||
    !vsix.includes(Buffer.from("extension.vsixmanifest")) ||
    !vsix.includes(Buffer.from("extension/package.nls.json")) ||
    !vsix.includes(Buffer.from("extension/LICENSE")) ||
    !vsix.includes(Buffer.from("extension/NOTICE")) ||
    !vsix.includes(Buffer.from("extension/SUPPORT.md")) ||
    !vsix.includes(Buffer.from("extension/SECURITY.md")) ||
    !vsix.includes(Buffer.from("extension/THIRD_PARTY_NOTICES.md")) ||
    !vsix.includes(Buffer.from("extension/dist/extension.js")) ||
    !vsix.includes(Buffer.from("extension/media/icon.png")) ||
    !vsix.includes(Buffer.from("extension/media/workflow.png")) ||
    !vsix.includes(Buffer.from("extension/media/provider-settings.png"))
  ) {
    throw new Error("The generated VSIX is missing required archive entries.");
  }
  if (vsix.includes(Buffer.from("extension/dist/extension.js.map"))) {
    throw new Error("The production VSIX must not include source maps.");
  }
  if (vsix.byteLength > 5_000_000) {
    throw new Error(
      `The production VSIX is unexpectedly large (${vsix.byteLength} bytes).`,
    );
  }
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
    throw error;
  }
}
process.stdout.write(
  `Package smoke passed on ${process.platform}/${process.arch} with Node ${process.version}.\n`,
);
