const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

const upperLayers = ['@/features/**', '@/store/**', '@/app/**', '@/components/**'];
const boundary = (groups, paths = []) => ['error', {
  patterns: [{ group: groups, allowTypeImports: true, message: 'Import capabilities from the domain or application boundary.' }],
  paths: paths.map((name) => ({ name, allowTypeImports: true, message: 'Keep rendering and persistence behind their owning layers.' })),
}];
const production = { ignores: ['**/*.test.ts', '**/*.test.tsx', '**/__tests__/**'] };

module.exports = defineConfig([
  expoConfig,
  { ignores: ['dist/**', 'output/**', '.qa-edge/**', '.codex-recovery/**'] },
  { ...production, files: ['src/services/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': boundary(upperLayers, ['react']) } },
  { ...production, files: ['src/db/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': boundary([...upperLayers, '@/services/**'], ['react']) } },
  { ...production, files: ['src/{utils,constants,domain}/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': boundary([...upperLayers, '@/services/**', '@/db/**'], ['react']) } },
  { ...production, files: ['src/types/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': boundary(upperLayers) } },
  { ...production, files: ['src/{app,features,components}/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': boundary(['@/db/**'], ['expo-sqlite', 'expo-sqlite/kv-store']) } },
]);
