// ESLint for TypeScript sources (code review, 2 December 2026, finding 5). Formatting is Prettier's job;
// these rules catch mistakes. Rules that the existing code does not meet yet are listed below as warnings
// with a reason, so CI stays green while they are fixed step by step.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {ignores: ['node_modules/', 'dist/', 'coverage/', '.harness/', 'migrations/', 'deploy/']},
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mjs,js}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        process: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
        Response: 'readonly',
        crypto: 'readonly',
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
      },
    },
    plugins: {'react-hooks': reactHooks},
    rules: {
      // Hooks must keep their call order; this one is never a style question.
      'react-hooks/rules-of-hooks': 'error',
      // An effect that leaves out a dependency on purpose says why in an eslint-disable comment.
      'react-hooks/exhaustive-deps': 'error',
      // Application code must not use `any`.
      '@typescript-eslint/no-explicit-any': 'error',
      // Unused names are mistakes, except a leading underscore (Express error handlers need four
      // parameters) and rest siblings, which drop one key from an object on purpose.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true},
      ],
      // Sanitizers strip control characters on purpose, so matching them in a regex is intended.
      'no-control-regex': 'off',
      // `catch {}` is used where a failure is deliberately ignored (best-effort cleanup, optional parsing).
      'no-empty': ['error', {allowEmptyCatch: true}],
    },
  },
  {
    // Tests read untyped JSON responses and database rows; typing every fixture adds noise, not safety.
    files: ['tests/**'],
    rules: {'@typescript-eslint/no-explicit-any': 'off'},
  },
);
