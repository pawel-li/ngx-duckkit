import nx from '@nx/eslint-plugin';
import baseConfig, { optionalWithoutUndefined } from './eslint.config.mjs';

/** The lint rules every component library shares: libs/sql-editor, libs/schema-tree, libs/upload. */
export async function componentLibrary() {
  return [
    ...nx.configs['flat/angular'],
    ...nx.configs['flat/angular-template'],
    ...baseConfig,
    {
      files: ['**/package.json'],
      rules: {
        '@nx/dependency-checks': [
          'error',
          {
            ignoredFiles: [
              '{projectRoot}/eslint.config.mjs',
              '{projectRoot}/**/*.spec.ts',
            ],
          },
        ],
      },
      languageOptions: { parser: await import('jsonc-eslint-parser') },
    },
    {
      files: ['**/*.ts'],
      rules: {
        '@angular-eslint/directive-selector': [
          'error',
          { type: 'attribute', prefix: 'dk', style: 'camelCase' },
        ],
        // `class` cannot be a property name that reads well, and `[class]` is what people expect.
        '@angular-eslint/no-input-rename': [
          'error',
          { allowedNames: ['class'] },
        ],
        '@angular-eslint/component-selector': [
          'error',
          { type: 'element', prefix: 'dk', style: 'kebab-case' },
        ],
      },
    },
    {
      files: ['**/*.ts'],
      ignores: ['**/*.spec.ts'],
      rules: { 'no-restricted-syntax': ['error', ...optionalWithoutUndefined] },
    },
    {
      // The styled components are copied into apps as they are, so they may use only what the
      // package exports.
      files: ['ui/src/**/*.ts'],
      ignores: ['**/*.spec.ts', 'ui/src/index.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['./*', '../*'],
                message:
                  'Import from the package by its name: this file is copied into apps.',
              },
            ],
          },
        ],
      },
    },
  ];
}
