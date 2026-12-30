// Builds the npm package into one directory: `node scripts/build-lib.mjs <outDir>`.
//
// Two steps, because the package has to be self-contained and typed:
//
// 1. **The modules** — Vite builds both entry points together. The private
//    runtime chunk keeps the same renderer constructors and module state for
//    both imports. It includes the rig-c core and runtime, whose TypeScript
//    entries are only available in the development install.
// 2. **The types** — `tsc -p tsconfig.build.json --emitDeclarationOnly`, one
//    `.d.ts` (+ map) per source module. After stripInternal, check every flat
//    declaration against the flat module set before leaving nested types behind.
//
// `tests/package.spec.ts` runs this into a temp directory and pins what it
// emits; `bun run build:lib` runs it into `dist/`.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-api';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv[2];
if (!outArg) {
  console.error('usage: node scripts/build-lib.mjs <outDir>');
  process.exit(2);
}
const outDir = resolve(process.cwd(), outArg);
const index = resolve(root, 'src/index.ts');

await build({
  root,
  configFile: false,
  // The demo's public/ holds the fetched fixtures; none of it is the package.
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir,
    emptyOutDir: false,
    sourcemap: true,
    minify: false,
    target: 'es2022',
    lib: {
      entry: {
        index,
        'composed-take': resolve(root, 'src/composed-take.ts'),
      },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`,
    },
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      output: {
        exports: 'named',
        chunkFileNames: '[name].js',
        manualChunks: { '_play-runtime': [index] },
      },
    },
  },
});

const tsc = resolve(root, 'node_modules', 'typescript', 'bin', 'tsc');
// Stage beside the destination so relative source paths in declaration maps
// still point to the same files after the move.
const stage = mkdtempSync(resolve(dirname(outDir), '.play-types-'));
try {
  const types = spawnSync(process.execPath, [tsc, '-p', resolve(root, 'tsconfig.build.json'), '--outDir', stage],
    { cwd: root, stdio: 'inherit' });
  if (types.error) throw types.error;
  if (types.status !== 0) process.exitCode = types.status ?? 1;
  else {
    const files = readdirSync(stage, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
    const declarations = files.filter(name => name.endsWith('.d.ts'));
    const modules = new Set(declarations.map(name => './' + name.replace(/\.d\.ts$/, '.js')));
    for (const name of declarations) checkReferences(name, modules);
    for (const name of files) copyFileSync(resolve(stage, name), resolve(outDir, name));
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}

// The package is self-contained. Only explicit sibling .js specifiers can
// resolve in both consumer modes. Include inline import types, augmentations,
// import-equals and triple-slash directives even in unexported declarations.
function checkReferences(name, modules) {
  const source = ts.createSourceFile(name, readFileSync(resolve(stage, name), 'utf8'), ts.ScriptTarget.Latest);
  if (source.parseDiagnostics.length) throw new Error(`Cannot parse ${name}: ${source.parseDiagnostics[0].messageText}`);
  function refuse(path) {
    throw new Error(`${name} references an unshipped declaration: ${path}`);
  }
  for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives]) refuse(ref.fileName);
  function visit(node) {
    let spec;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) refuse(node.argument.getText(source));
      spec = node.argument.literal;
    } else if (ts.isExternalModuleReference(node)) spec = node.expression;
    else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) spec = node.name;
    if (spec && !modules.has(spec.text)) refuse(spec.text);
    ts.forEachChild(node, visit);
  }
  visit(source);
}
