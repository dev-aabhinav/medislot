// ESLint "flat config": one array of rule sets, applied top to bottom.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      // Allow intentionally unused arguments if they start with _ (e.g. Express
      // error handlers must declare 4 arguments even if `next` is unused).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Forces `import type` for type-only imports, which Node's type
      // stripping needs to know what to delete.
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // k6 load-test scripts run in k6's own JavaScript engine, which provides these globals.
    files: ['bench/k6/**/*.js'],
    languageOptions: { globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly' } },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
);
