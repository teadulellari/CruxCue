import { posix } from "node:path";

import {
  Language,
  Parser,
  type Node as SyntaxNode,
} from "web-tree-sitter";

import type { JavaSymbolChange } from "../domain/schemas";
import type { LineRange } from "../git/staged-files";

const TYPE_NODES = [
  "class_declaration",
  "interface_declaration",
  "enum_declaration",
  "record_declaration",
] as const;
const METHOD_NODES = ["method_declaration", "constructor_declaration"];
const SPRING_STEREOTYPES = [
  "RestController",
  "Controller",
  "Service",
  "Repository",
  "Component",
  "Configuration",
] as const;

let javaLanguagePromise: Promise<Language> | undefined;
let configuredWasmPaths:
  | {
      readonly runtime: string;
      readonly java: string;
    }
  | undefined;

export function configureJavaParserWasmPaths(paths: {
  readonly runtime: string;
  readonly java: string;
}): void {
  if (javaLanguagePromise !== undefined) {
    if (
      configuredWasmPaths?.runtime === paths.runtime &&
      configuredWasmPaths.java === paths.java
    ) {
      return;
    }
    throw new Error("Java parser WASM paths must be configured before analysis.");
  }
  configuredWasmPaths = paths;
}

async function loadJavaLanguage(): Promise<Language> {
  javaLanguagePromise ??= (async () => {
    await Parser.init({
      locateFile: () =>
        configuredWasmPaths?.runtime ??
        require.resolve("web-tree-sitter/web-tree-sitter.wasm"),
    });
    return await Language.load(
      configuredWasmPaths?.java ??
        require.resolve("tree-sitter-java/tree-sitter-java.wasm"),
    );
  })();

  return await javaLanguagePromise;
}

function intersectsChangedLines(
  node: SyntaxNode,
  ranges: readonly LineRange[],
): boolean {
  const nodeStart = node.startPosition.row + 1;
  const nodeEnd = node.endPosition.row + 1;
  return ranges.some(
    (range) => range.start <= nodeEnd && range.end >= nodeStart,
  );
}

function findEnclosingType(node: SyntaxNode): SyntaxNode | undefined {
  let current: SyntaxNode | null = node;
  while (current !== null) {
    if ((TYPE_NODES as readonly string[]).includes(current.type)) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function findEnclosingMethod(node: SyntaxNode): SyntaxNode | undefined {
  let current: SyntaxNode | null = node;
  while (current !== null) {
    if (METHOD_NODES.includes(current.type)) return current;
    current = current.parent;
  }
  return undefined;
}

export interface JavaCallTarget {
  readonly className: string;
  readonly symbolName: string;
}

export interface LexicalJavaCaller {
  readonly file: string;
  readonly className: string;
  readonly symbolName: string;
  readonly lineStart: number;
  readonly targetClassName: string;
  readonly targetSymbolName: string;
  readonly sameClassInvocation: boolean;
}

function lowerCamel(value: string): string {
  return value.length === 0
    ? value
    : `${value[0]?.toLowerCase() ?? ""}${value.slice(1)}`;
}

export async function extractLexicalJavaCallers(
  file: string,
  source: string,
  targets: readonly JavaCallTarget[],
): Promise<readonly LexicalJavaCaller[]> {
  if (targets.length === 0) return [];
  const language = await loadJavaLanguage();
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse(source);
  if (tree === null) {
    parser.delete();
    return [];
  }
  try {
    return tree.rootNode
      .descendantsOfType("method_invocation")
      .flatMap((invocation) => {
        const method = invocation.childForFieldName("name")?.text;
        const receiver = invocation.childForFieldName("object")?.text;
        if (method === undefined) return [];
        const callerMethod = findEnclosingMethod(invocation);
        const callerType = findEnclosingType(invocation);
        if (callerMethod === undefined || callerType === undefined) return [];
        const callerClassName =
          callerType.childForFieldName("name")?.text ?? posix.basename(file, ".java");
        const callerSymbolName = callerMethod.childForFieldName("name")?.text;
        if (callerSymbolName === undefined) return [];

        return targets.flatMap((target) => {
          if (method !== target.symbolName) return [];
          const expectedReceiver = lowerCamel(target.className);
          const sameClass = callerClassName === target.className;
          const receiverMatches =
            receiver === target.className ||
            receiver === expectedReceiver ||
            (receiver !== undefined &&
              new RegExp(
                `\\b${target.className}\\s+${receiver.replaceAll("$", "\\$")}\\b`,
              ).test(source));
          if (!sameClass && !receiverMatches) return [];
          return [
            {
              file,
              className: callerClassName,
              symbolName: callerSymbolName,
              lineStart: callerMethod.startPosition.row + 1,
              targetClassName: target.className,
              targetSymbolName: target.symbolName,
              sameClassInvocation:
                sameClass && (receiver === undefined || receiver === "this"),
            },
          ];
        });
      })
      .filter(
        (caller, index, all) =>
          all.findIndex(
            (candidate) =>
              candidate.file === caller.file &&
              candidate.className === caller.className &&
              candidate.symbolName === caller.symbolName &&
              candidate.targetClassName === caller.targetClassName &&
              candidate.targetSymbolName === caller.targetSymbolName,
          ) === index,
      );
  } finally {
    tree.delete();
    parser.delete();
  }
}

function annotationNames(node: SyntaxNode): string[] {
  const modifiers = node.namedChildren.find(
    (child) => child.type === "modifiers",
  );
  if (modifiers === undefined) {
    return [];
  }

  return modifiers
    .descendantsOfType(["marker_annotation", "annotation"])
    .map((annotation) => annotation.childForFieldName("name")?.text)
    .filter((name): name is string => name !== undefined)
    .map((name) => name.split(".").at(-1) ?? name);
}

function classKind(node: SyntaxNode): JavaSymbolChange["classKind"] {
  switch (node.type) {
    case "interface_declaration":
      return "interface";
    case "enum_declaration":
      return "enum";
    case "record_declaration":
      return "record";
    default:
      return "class";
  }
}

function sameNode(left: SyntaxNode | undefined, right: SyntaxNode): boolean {
  return (
    left !== undefined &&
    left.startIndex === right.startIndex &&
    left.endIndex === right.endIndex &&
    left.type === right.type
  );
}

function implementedInterfaces(typeNode: SyntaxNode): string[] {
  const body = typeNode.childForFieldName("body");
  const header = typeNode.text.slice(
    0,
    body === null ? typeNode.text.length : body.startIndex - typeNode.startIndex,
  );
  const match = /\bimplements\s+(.+)$/s.exec(header);
  if (match?.[1] === undefined) return [];
  return match[1]
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function injectedDependencies(typeNode: SyntaxNode): JavaSymbolChange["injectedDependencies"] {
  const constructorParameters = new Map<string, string>();
  for (const constructor of typeNode
    .descendantsOfType("constructor_declaration")
    .filter((node) => sameNode(findEnclosingType(node), typeNode))) {
    for (const parameter of constructor.descendantsOfType("formal_parameter")) {
      const name = parameter.childForFieldName("name")?.text;
      const type = parameter.childForFieldName("type")?.text;
      if (name !== undefined && type !== undefined) {
        constructorParameters.set(name, type);
      }
    }
  }

  const dependencies: JavaSymbolChange["injectedDependencies"] = [];
  for (const field of typeNode
    .descendantsOfType("field_declaration")
    .filter((node) => sameNode(findEnclosingType(node), typeNode))) {
    const type = field.childForFieldName("type")?.text;
    if (type === undefined) continue;
    const fieldAnnotations = annotationNames(field);
    const fieldInjected = fieldAnnotations.some((annotation) =>
      ["Autowired", "Inject", "Resource"].includes(annotation),
    );
    for (const declarator of field.namedChildren.filter(
      (child) => child.type === "variable_declarator",
    )) {
      const name = declarator.childForFieldName("name")?.text;
      if (name === undefined) continue;
      if (constructorParameters.has(name)) {
        dependencies.push({ name, type, injection: "constructor" });
      } else if (fieldInjected) {
        dependencies.push({ name, type, injection: "field" });
      }
    }
  }
  return dependencies.filter(
    (dependency, index, all) =>
      all.findIndex((candidate) => candidate.name === dependency.name) === index,
  );
}

function directCalls(symbolNode: SyntaxNode): JavaSymbolChange["directCalls"] {
  return symbolNode
    .descendantsOfType("method_invocation")
    .flatMap((invocation) => {
      const receiver = invocation.childForFieldName("object")?.text;
      const method = invocation.childForFieldName("name")?.text;
      if (method === undefined) return [];
      return [
        {
          ...(receiver === undefined ? {} : { receiver }),
          method,
          expression: invocation.text,
        },
      ];
    })
    .filter(
      (call, index, all) =>
        all.findIndex((candidate) => candidate.expression === call.expression) ===
        index,
    );
}

function configurationKeys(
  typeNode: SyntaxNode,
  calls: JavaSymbolChange["directCalls"],
): string[] {
  const keys: string[] = [];
  for (const match of typeNode.text.matchAll(/\$\{([^}:]+)(?::[^}]*)?}/g)) {
    if (match[1] !== undefined) keys.push(match[1]);
  }
  for (const match of typeNode.text.matchAll(
    /@ConfigurationProperties\s*\(\s*(?:prefix\s*=\s*)?"([^"]+)"/g,
  )) {
    if (match[1] !== undefined) keys.push(match[1]);
  }
  for (const call of calls) {
    if (!["getProperty", "getRequiredProperty"].includes(call.method)) continue;
    const match = /\(\s*"([^"]+)"/.exec(call.expression);
    if (match?.[1] !== undefined) keys.push(match[1]);
  }
  return [...new Set(keys)].sort();
}

function repositoryOperationKind(
  method: string,
): JavaSymbolChange["repositoryOperations"][number]["kind"] {
  const normalized = method.toLowerCase();
  if (/^(delete|remove|purge|truncate)/.test(normalized)) return "delete";
  if (/^(save|insert|update|upsert|persist|flush)/.test(normalized)) {
    return "write";
  }
  if (/^(find|get|read|load|count|exists|query|search)/.test(normalized)) {
    return "read";
  }
  return "other";
}

function repositoryOperations(
  dependencies: JavaSymbolChange["injectedDependencies"],
  calls: JavaSymbolChange["directCalls"],
): JavaSymbolChange["repositoryOperations"] {
  const repositories = new Set(
    dependencies
      .filter(
        (dependency) =>
          dependency.type.endsWith("Repository") ||
          dependency.name.toLowerCase().includes("repository"),
      )
      .map((dependency) => dependency.name),
  );
  const operations = calls.flatMap((call) => {
    if (call.receiver === undefined || !repositories.has(call.receiver)) return [];
    return [
      {
        repository: call.receiver,
        method: call.method,
        kind: repositoryOperationKind(call.method),
      },
    ];
  });
  return operations.filter(
    (operation, index, all) =>
      all.findIndex(
        (candidate) =>
          candidate.repository === operation.repository &&
          candidate.method === operation.method,
      ) === index,
  );
}

export async function extractChangedJavaSymbols(
  file: string,
  source: string,
  ranges: readonly LineRange[],
): Promise<JavaSymbolChange[]> {
  if (ranges.length === 0) {
    return [];
  }

  const METHODS = new Set<string>(METHOD_NODES);
  const language = await loadJavaLanguage();
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse(source);

  if (tree === null) {
    parser.delete();
    return [];
  }

  try {
    const methods = tree.rootNode
      .descendantsOfType(METHOD_NODES)
      .filter((node) => intersectsChangedLines(node, ranges))
      .sort(
        (left, right) =>
          left.endIndex - left.startIndex - (right.endIndex - right.startIndex),
      );
    const types = tree.rootNode.descendantsOfType([...TYPE_NODES]).filter(type =>
      ranges.some(range => intersectsChangedLines(type, [range]) && !methods.some(method =>
        range.start >= method.startPosition.row + 1 && range.end <= method.endPosition.row + 1)),
    );
    return [...methods, ...types].flatMap(symbolNode => {
    const changedMethod = METHODS.has(symbolNode.type) ? symbolNode : undefined;
    const changedType = changedMethod === undefined ? symbolNode : findEnclosingType(changedMethod);
    if (changedType === undefined) return [];
    const className =
      changedType.childForFieldName("name")?.text ??
      posix.basename(file, ".java");
    const typeAnnotations = annotationNames(changedType);
    const symbolAnnotations =
      changedMethod === undefined ? [] : annotationNames(changedMethod);
    const annotations = [...new Set([...typeAnnotations, ...symbolAnnotations])];
    const springStereotype = SPRING_STEREOTYPES.find((stereotype) =>
      typeAnnotations.includes(stereotype),
    );
    const methodName = changedMethod?.childForFieldName("name")?.text;
    const dependencies = injectedDependencies(changedType);
    const calls = directCalls(symbolNode);

    return [{
      file,
      className,
      classKind: classKind(changedType),
      symbolName: methodName ?? className,
      symbolKind:
        changedMethod?.type === "constructor_declaration"
          ? "constructor"
          : changedMethod === undefined
            ? "type"
            : "method",
      lineStart: symbolNode.startPosition.row + 1,
      lineEnd: symbolNode.endPosition.row + 1,
      changedLines: ranges.filter(range => intersectsChangedLines(symbolNode, [range])).map(range => ({
        start: Math.max(range.start, symbolNode.startPosition.row + 1),
        end: Math.min(range.end, symbolNode.endPosition.row + 1),
      })),
      annotations,
      implementedInterfaces: implementedInterfaces(changedType),
      injectedDependencies: dependencies,
      directCalls: calls,
      configurationKeys: configurationKeys(changedType, calls),
      repositoryOperations: repositoryOperations(dependencies, calls),
      ...(springStereotype === undefined ? {} : { springStereotype }),
      source: symbolNode.text,
      parserHasError: tree.rootNode.hasError,
    }];
    });
  } finally {
    tree.delete();
    parser.delete();
  }
}

/** Compatibility helper; analysis consumes the complete symbol collection. */
export async function extractChangedJavaSymbol(file: string, source: string, ranges: readonly LineRange[]): Promise<JavaSymbolChange | undefined> {
  return (await extractChangedJavaSymbols(file, source, ranges))[0];
}
