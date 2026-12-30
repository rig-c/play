import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript-api';

function dependencies(file: string, text: string): Set<string> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const edges = new Set<string>();
  function visit(node: ts.Node): void {
    let target: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) target = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) target = node.argument.literal;
    else if (ts.isExternalModuleReference(node)) target = node.expression;
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) target = node.arguments[0];
    if (target && ts.isStringLiteralLike(target) && target.text.startsWith('.')) {
      edges.add(join(dirname(file), target.text.replace(/\.js$/, '.ts')));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return edges;
}

test('the source graph includes erased imports and re-exports', () => {
  expect([...dependencies('a.ts', `
    import type { T } from './b.js';
    export type { U } from './c.js';
    type V = import('./d.js').V;
    export * from './e.js';
    import './f.js';
    void import('./g.js');
  `)]).toEqual(['b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts']);
});

test('source modules have no circular dependencies, including types', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(0);
  const graph = new Map(files.map(file => [file, dependencies(file, readFileSync(join('src', file), 'utf8'))]));
  const finished = new Set<string>();
  function visit(file: string, path: string[]): void {
    if (finished.has(file)) return;
    const trace = [...path, file];
    if (path.includes(file)) throw new Error(`Circular dependency: ${trace.join(' -> ')}`);
    const edges = graph.get(file);
    if (!edges) throw new Error(`Unresolved dependency: ${trace.join(' -> ')}`);
    for (const next of edges) visit(next, trace);
    finished.add(file);
  }
  for (const file of files) visit(file, []);
});
