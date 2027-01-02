import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';

const HOOK_NAME_RE = /^use[A-Z]/;

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclarationBase {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function getHookCallName(node: ts.CallExpression): string | null {
  const callee = node.expression;
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : '';
  return HOOK_NAME_RE.test(name) ? name : null;
}

function getConditionalAncestor(node: ts.Node, body: ts.Block): ts.Node | null {
  let current = node.parent;
  while (current && current !== body) {
    if (
      ts.isIfStatement(current) ||
      ts.isSwitchStatement(current) ||
      ts.isForStatement(current) ||
      ts.isForOfStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isWhileStatement(current) ||
      ts.isDoStatement(current) ||
      ts.isConditionalExpression(current) ||
      (ts.isBinaryExpression(current) &&
        (current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          current.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          current.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

test('client React components and hooks follow Rules of Hooks ordering', () => {
  const clientDir = ts.sys.resolvePath('src/client');
  const files = ts.sys.readDirectory(clientDir, ['.ts', '.tsx'], ['node_modules']);
  assert.ok(files.length > 0, `Expected client source files under ${clientDir}`);

  const violations: string[] = [];

  for (const file of files) {
    const sourceText = ts.sys.readFile(file);
    assert.ok(typeof sourceText === 'string', `Could not read ${file}`);
    const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
    const relPath = file.replace(/\\/g, '/').replace(/^.*\/src\/client\//, 'src/client/');

    const checkFunctionBody = (fnNode: ts.FunctionLikeDeclarationBase, fnName: string) => {
      if (!fnNode.body || !ts.isBlock(fnNode.body)) return;
      const body = fnNode.body;
      let firstReturnLine: number | null = null;

      for (const stmt of body.statements) {
        const scanHooks = (n: ts.Node) => {
          if (n !== fnNode && isFunctionLike(n)) return;
          if (ts.isCallExpression(n)) {
            const hookName = getHookCallName(n);
            if (hookName) {
              const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
              if (firstReturnLine !== null) {
                violations.push(
                  `${relPath}:${line} (${fnName}): hook "${hookName}" called after return at line ${firstReturnLine}`,
                );
              }
              if (getConditionalAncestor(n, body)) {
                violations.push(
                  `${relPath}:${line} (${fnName}): hook "${hookName}" called inside a conditional or loop`,
                );
              }
            }
          }
          ts.forEachChild(n, scanHooks);
        };

        const scanReturns = (n: ts.Node) => {
          if (firstReturnLine !== null) return;
          if (n !== fnNode && isFunctionLike(n)) return;
          if (ts.isReturnStatement(n)) {
            firstReturnLine = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
            return;
          }
          ts.forEachChild(n, scanReturns);
        };

        scanHooks(stmt);
        scanReturns(stmt);
      }
    };

    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node)) {
        checkFunctionBody(node, node.name?.text || '<anonymous>');
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        checkFunctionBody(node.initializer, node.name.text);
      } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        const parent = node.parent;
        const alreadyChecked =
          parent &&
          ts.isVariableDeclaration(parent) &&
          ts.isIdentifier(parent.name) &&
          parent.initializer === node;
        if (!alreadyChecked) {
          checkFunctionBody(node, '<inline>');
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Rules-of-Hooks violations detected:\n${violations.join('\n')}`,
  );
});
