import { FlatCompat } from '@eslint/eslintrc'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const compat = new FlatCompat({ baseDirectory: __dirname })

export default [
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.next/**',
      '**/out/**',
      '**/.playwright-mcp/**',
      '**/infrastructure/vscode/**',
      '**/skills/workflows/*.js',
      '**/.claude/**',
      '**/next-env.d.ts',
      // Runtime artifacts (telemetry queue, task-runner scratch output). ESLint 9+
      // lints dotfiles, so without this the generated
      // `.mipham/task-runner-test/solution.ts` is parsed as project source.
      '**/.mipham/**',
      // Fixtures are deliberately wrong; see test/integrity/lint-rules.test.ts.
      'apps/cli/test/integrity/fixtures/**',
      // Stryker's sandbox: a full copy of apps/cli (`pnpm mutate`). Same dotfile
      // trap as `.mipham` above — and it is not merely transient: Stryker removes
      // the temp dir only after a *successful* run, so an interrupted or failed
      // one leaves a copy behind (observed: 3 dirs / 269 MB), which then turns
      // `pnpm lint` red with ~1,800 errors from files nobody edited.
      '**/.stryker-tmp/**',
      // Downloaded benchmark datasets and their runtime output. Same trap as
      // `.stryker-tmp` above — these are gitignored, but ESLint does not read
      // `.gitignore`, and upstream task fixtures are not ours to lint: the
      // `terminal-bench@2.0` set ships `make-doom-for-mips/.../vm.js` (uses
      // `require()`) and `install-windows-3.11/.../webaudio.js`. Paths are
      // anchored rather than `**/jobs/**` so an unrelated `jobs/` directory
      // elsewhere cannot be silently exempted.
      'benchmarks/.datasets/**',
      'benchmarks/jobs/**',
    ],
  },
  ...compat.extends('plugin:@typescript-eslint/recommended'),
  {
    // Type information is a precondition for the type-aware rules below: with
    // no projectService the parser has no types and `no-floating-promises`
    // cannot run at all.
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: {
          // Build/config entry points sit outside every tsconfig; without this
          // the parser aborts the whole file with
          // "was not found by the project service".
          // Listed one by one, not `apps/cli/scripts/*.ts`: a script that a test
          // imports is already in the project service, and being in BOTH is a
          // parse error ("included by allowDefaultProject but also was found in
          // the project service"). `test-report-audit.ts` is such a file.
          allowDefaultProject: [
            'apps/cli/scripts/generate-bundled-skills.ts',
            'apps/cli/scripts/sync-counts.ts',
            'apps/cli/scripts/sync-mipham-models.ts',
            'apps/cli/vitest.config.ts',
            'apps/cli/vitest.setup.ts',
            'apps/desktop/vite.config.ts',
            'apps/telemetry/vitest.config.ts',
          ],
        },
        tsconfigRootDir: __dirname,
      },
    },
    rules: {
      // `error`, not `warn`: the root lint script is a bare `eslint .` with no
      // `--max-warnings`, so a warning here would never fail anything.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
]
