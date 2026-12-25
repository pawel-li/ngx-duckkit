import nx from '@nx/eslint-plugin';

/**
 * For `no-restricted-syntax`, in the libraries. An app with `exactOptionalPropertyTypes` can pass
 * `{ timeout: maybeUndefined }` only if the type says so. `unknown` takes `undefined` as it is.
 */
export const optionalWithoutUndefined = [
  ':not(TSUnionType, TSUndefinedKeyword, TSUnknownKeyword)',
  'TSUnionType > :last-child:not(TSUndefinedKeyword)',
].map((type) => ({
  selector: `TSPropertySignature[optional=true] > TSTypeAnnotation > ${type}`,
  message:
    'End the type with `| undefined`, for apps that compile with exactOptionalPropertyTypes.',
}));

const eslintConfig = [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: ['**/dist', '**/out-tsc'],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          // A component library works without the others, so an app installs only what it uses.
          depConstraints: [
            { sourceTag: 'type:core', onlyDependOnLibsWithTags: [] },
            {
              sourceTag: 'type:component',
              onlyDependOnLibsWithTags: ['type:core'],
            },
            { sourceTag: 'type:app', onlyDependOnLibsWithTags: ['*'] },
          ],
        },
      ],
    },
  },
  {
    // A user's app, which gets the libraries from npm packages.
    files: ['e2e/app/**/*.ts'],
    rules: { '@nx/enforce-module-boundaries': 'off' },
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs',
    ],
    // Override or add rules here
    rules: {},
  },
];

export default eslintConfig;
