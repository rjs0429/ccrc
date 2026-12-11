import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

// A check that forgets to wait for an async one gets a promise, which is always there: the type check catches it in an
// if, but not negated, on the right of `in`, compared, given to Boolean(), or returned from a filter's test. The
// broker's own async functions are looked for in those places, called there or through a name given the call.

const src = path.resolve(import.meta.dirname, "../src");
const files = fs
  .readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
  .map((f) => path.join(src, f));
const sources = files.map((f) => ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));

type Fn = ts.SignatureDeclaration & { type?: ts.TypeNode; modifiers?: ts.NodeArray<ts.ModifierLike> };

const isAsync = (f: Fn): boolean =>
  Boolean(f.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) || /^Promise</.test(f.type?.getText() ?? "");

// The names declared as functions, methods or function-typed members, by whether each gives a promise.
function declared(): { async: Set<string>; sync: Set<string> } {
  const out = { async: new Set<string>(), sync: new Set<string>() };
  const note = (name: ts.Node | undefined, f: Fn) => {
    if (name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name))) (isAsync(f) ? out.async : out.sync).add(name.text);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isMethodSignature(n)) note(n.name, n);
    else if ((ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isPropertyAssignment(n)) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) note(n.name, n.initializer);
    else if (ts.isPropertySignature(n) && n.type && ts.isFunctionTypeNode(n.type)) note(n.name, n.type);
    ts.forEachChild(n, visit);
  };
  for (const sf of sources) visit(sf);
  return out;
}

const names = declared();
const ASYNC = new Set([...names.async].filter((n) => !names.sync.has(n)));
// Method names the standard library also gives synchronous methods (a Map's get, a Set's has).
const COMMON = new Set(["get", "set", "has", "delete", "add", "clear", "list", "open", "read", "write", "close", "stat", "lstat", "load", "call", "send", "run", "start", "stop", "next", "emit", "keys", "values", "entries"]);
const PREDICATES = new Set(["filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex"]);

const bare = (e: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
};

// Whether e calls one of the broker's async functions; not through ?., where no promise may come.
const callsAsync = (e: ts.Expression): boolean => {
  const c = bare(e);
  if (!ts.isCallExpression(c) || ts.isOptionalChain(c)) return false;
  const f = bare(c.expression);
  if (ts.isIdentifier(f)) return ASYNC.has(f.text);
  return ts.isPropertyAccessExpression(f) && ASYNC.has(f.name.text) && !COMMON.has(f.name.text);
};

// The declaration a name refers to where it is used, by the blocks and functions around it.
function declarationOf(id: ts.Identifier): ts.VariableDeclaration | ts.ParameterDeclaration | undefined {
  const named = (d: ts.VariableDeclaration | ts.ParameterDeclaration) => ts.isIdentifier(d.name) && d.name.text === id.text;
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) {
      const p = n.parameters.find(named);
      if (p) return p;
    }
    const statements = ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseClause(n) || ts.isDefaultClause(n) ? n.statements : undefined;
    for (const s of statements ?? []) if (ts.isVariableStatement(s)) {
      const d = s.declarationList.declarations.find(named);
      if (d) return d;
    }
    if ((ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
      const d = n.initializer.declarations.find(named);
      if (d) return d;
    }
  }
  return undefined;
}

// Whether a statement lies in a try block whose catch, in the same function, is meant for what it throws.
function caught(n: ts.Node): boolean {
  for (let at: ts.Node = n; at.parent && !ts.isFunctionLike(at.parent); at = at.parent) {
    if (ts.isTryStatement(at.parent) && at.parent.tryBlock === at && at.parent.catchClause) return true;
  }
  return false;
}

// Where a promise stands for its result in a file: each as "file:line text".
function misused(sf: ts.SourceFile): string[] {
  const found: string[] = [];
  const promise = (e: ts.Expression | undefined): boolean => {
    if (!e) return false;
    const b = bare(e);
    if (callsAsync(b)) return true;
    if (!ts.isIdentifier(b)) return false;
    const d = declarationOf(b);
    return Boolean(d && ts.isVariableDeclaration(d) && d.initializer && callsAsync(d.initializer));
  };
  const at = (n: ts.Node) => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    found.push(`${path.relative(src, sf.fileName)}:${line + 1} ${n.getText(sf).slice(0, 120)}`);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken && promise(n.operand)) at(n);
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op === ts.SyntaxKind.InKeyword && promise(n.right)) at(n);
      const compares = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken];
      if (compares.includes(op) && (promise(n.left) || promise(n.right))) at(n);
      const logical = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken];
      if (logical.includes(op) && (promise(n.left) || promise(n.right))) at(n);
    }
    if ((ts.isIfStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) && promise(n.expression)) at(n.expression);
    if (ts.isReturnStatement(n) && n.expression && callsAsync(n.expression) && caught(n)) at(n);
    if (ts.isConditionalExpression(n) && promise(n.condition)) at(n);
    if (ts.isCallExpression(n)) {
      const f = bare(n.expression);
      if (ts.isIdentifier(f) && f.text === "Boolean" && promise(n.arguments[0])) at(n);
      if (ts.isPropertyAccessExpression(f) && PREDICATES.has(f.name.text)) {
        const test = n.arguments[0];
        if (test && (ts.isArrowFunction(test) || ts.isFunctionExpression(test)) && !test.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
          if (ts.isArrowFunction(test) && !ts.isBlock(test.body) && promise(test.body)) at(n);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test("no check of the broker stands on a promise for the answer it gives", () => {
  assert.ok(ASYNC.has("guardOf") && ASYNC.has("newRootCheck") && ASYNC.has("keptAccess") && ASYNC.has("folderReach"), "the scan sees the async checks");
  assert.deepEqual(sources.flatMap(misused), []);
});

test("the scan finds a forgotten wait in each of those places", () => {
  const probe = ts.createSourceFile(
    path.join(src, "probe.ts"),
    [
      "async function f(g: Guard) {",
      "  if (!guardOf(a, [])) return;",
      "  const checked = newRootCheck(entry);",
      '  if ("refused" in checked) return;',
      "  if (folderReach(dir) === \"slow\") return;",
      "  const ok = Boolean(wideFolder(dir));",
      "  const left = list.filter((d) => wideFolder(d));",
      "}",
    ].join("\n"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  assert.equal(misused(probe).length, 5);
});
