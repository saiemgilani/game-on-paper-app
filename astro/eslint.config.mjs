import { defineConfig } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import svelte from 'eslint-plugin-svelte';
import ts from 'typescript-eslint';

// Astro check owns type diagnostics. These rules catch defects in control
// flow, object literals and component markup without imposing a formatter.
export default defineConfig(
  { ignores: ['dist/**', '.astro/**', '.wrangler/**', '.cloudflare/**', 'public/assets/js/bootstrap*.js', 'public/assets/js/*.min.js', 'worker-configuration.d.ts'] },
  {
    files: ['**/*.ts'],
    languageOptions: { parser: ts.parser },
    plugins: { '@typescript-eslint': ts.plugin },
    rules: {
      '@typescript-eslint/no-duplicate-enum-values': 'error',
      '@typescript-eslint/no-extra-non-null-assertion': 'error',
      '@typescript-eslint/no-misused-new': 'error',
    },
  },
  astro.configs.base,
  svelte.configs.base,
  { files: ['**/*.{astro,svelte}'], languageOptions: { parserOptions: { parser: ts.parser } } },
  {
    files: ['**/*.astro'],
    rules: {
      'astro/no-conflict-set-directives': 'error',
      'astro/valid-compile': 'error',
    },
  },
  {
    files: ['**/*.svelte'],
    rules: {
      'svelte/no-dupe-else-if-blocks': 'error',
      'svelte/no-dupe-on-directives': 'error',
      'svelte/no-dupe-style-properties': 'error',
      'svelte/no-dupe-use-directives': 'error',
      'svelte/infinite-reactive-loop': 'error',
    },
  },
  {
    files: ['**/*.{js,mjs,ts,astro,svelte}'],
    rules: {
      'no-async-promise-executor': 'error',
      'no-constant-binary-expression': 'error',
      'no-dupe-else-if': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-fallthrough': 'error',
      'no-prototype-builtins': 'error',
      'no-self-assign': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error',
      'no-unsafe-optional-chaining': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
    },
  },
);
