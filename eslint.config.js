import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      // Installed third-party packages, including bench/oracle's isolated install.
      '**/node_modules/**',
      // Generated library and demo build output.
      'dist/**',
      // Generated benchmark build output.
      'dist-bench/**',
      // Generated Playwright test results and captures.
      'test-results/**',
      // Generated Playwright HTML report.
      'playwright-report/**',
      // Generated local benchmark output.
      'bench-results/**',
      // Generated rigc gallery and test rig builds from scripts/fetch-assets.sh.
      'public/rigs/**',
      // Generated benchmark fixture builds.
      'public/bench/**',
      // Generated baseline checkout for the load benchmark.
      'bench/base.generated/**',
      // Generated baseline entry module for the load benchmark.
      'bench/load-base.generated.ts',
      // Immutable test fixture packages and SHA-pinned reproduction scripts.
      'tests/fixtures/**',
    ],
  },
  {
    files: [
      '*.{ts,js,mjs,cjs}',
      'src/**/*.{ts,js,mjs,cjs}',
      'samples/**/*.{ts,js,mjs,cjs}',
      'bench/**/*.{ts,js,mjs,cjs}',
      'scripts/**/*.{ts,js,mjs,cjs}',
      'tests/**/*.{ts,js,mjs,cjs}',
    ],
    languageOptions: {
      parser: tseslint.parser,
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
      'no-duplicate-imports': 'error',
    },
  },
];
