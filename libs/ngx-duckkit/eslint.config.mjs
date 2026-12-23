import nx from '@nx/eslint-plugin';
import baseConfig from '../../eslint.config.mjs';

// Layout of src/lib: three layers, each holding one folder per module
// (src/lib/<layer>/<name>/<name>.ts), with the module's types in types.ts and its constants in
// constants.ts next to it. A layer imports only from the layers below it:
//
//   resource/   what components call (sqlResource)
//   database/   DuckDB-WASM inside Angular (DuckDB service, instantiate)
//   core/       plain TypeScript: no Angular, no DuckDB-WASM (sql tag, rows)
//
// Specs are exempt from the declaration and import rules.

// A module-level declaration, exported or not.
const TOP_LEVEL = ':matches(Program, Program > ExportNamedDeclaration) >';
const FUNCTION = '/^(Arrow)?FunctionExpression$/';

const typesOutsideTypesFile = [
  {
    selector: `${TOP_LEVEL} :matches(TSInterfaceDeclaration, TSTypeAliasDeclaration)`,
    message: 'Declare types in types.ts, in the same folder.',
  },
  {
    selector: 'TSEnumDeclaration',
    message: 'Use a union type in types.ts instead of an enum.',
  },
];

const constantsOutsideConstantsFile = [
  {
    selector: `${TOP_LEVEL} VariableDeclaration[kind='const'] > VariableDeclarator[init.type!=${FUNCTION}]`,
    message: 'Declare constants in constants.ts, in the same folder.',
  },
];

const valuesInTypesFile = [
  {
    selector: `${TOP_LEVEL} :matches(VariableDeclaration, FunctionDeclaration, ClassDeclaration, TSEnumDeclaration)`,
    message:
      'types.ts holds only types. Put constants in constants.ts and code in the module file.',
  },
];

const codeInConstantsFile = [
  {
    selector: `${TOP_LEVEL} :matches(FunctionDeclaration, ClassDeclaration, VariableDeclaration[kind!='const'])`,
    message:
      'constants.ts holds only constants. Put functions and classes in the module file.',
  },
  {
    selector: `${TOP_LEVEL} VariableDeclaration > VariableDeclarator[init.type=${FUNCTION}]`,
    message:
      'constants.ts holds only constants. Put functions and classes in the module file.',
  },
];

const fileOutsideModuleFolder = [
  {
    selector: 'Program',
    message:
      'Put each module in its own folder inside a layer: src/lib/{core,database,resource}/<name>/<name>.ts, with types.ts and constants.ts next to it.',
  },
];

const coreImports = {
  patterns: [
    {
      group: ['@angular/*', '@duckdb/*'],
      message: 'core/ is plain TypeScript: no Angular or DuckDB-WASM imports.',
    },
    {
      group: ['**/database/**', '**/resource/**'],
      message:
        'core/ is the bottom layer: it imports nothing from database/ or resource/.',
    },
  ],
};

const databaseImports = {
  patterns: [
    {
      group: ['**/resource/**'],
      message: 'database/ may import from core/, never from resource/.',
    },
  ],
};

const eslintConfig = [
  ...nx.configs['flat/angular'],
  ...nx.configs['flat/angular-template'],
  ...baseConfig,
  {
    files: ['**/*.json'],
    rules: {
      '@nx/dependency-checks': [
        'error',
        {
          ignoredFiles: [
            '{projectRoot}/eslint.config.{js,cjs,mjs,ts,cts,mts}',
            '{projectRoot}/src/**/*.spec.ts',
            '{projectRoot}/src/testing/**',
            '{projectRoot}/testing/**/*.spec.ts',
          ],
          // The Angular CLI has them for the generators in schematics/.
          ignoredDependencies: [
            '@angular-devkit/schematics',
            '@schematics/angular',
          ],
        },
      ],
    },
    languageOptions: {
      parser: await import('jsonc-eslint-parser'),
    },
  },
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/directive-selector': [
        'error',
        {
          type: 'attribute',
          prefix: 'lib',
          style: 'camelCase',
        },
      ],
      '@angular-eslint/component-selector': [
        'error',
        {
          type: 'element',
          prefix: 'lib',
          style: 'kebab-case',
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    // Override or add rules here
    rules: {},
  },
  // Each block below replaces the `no-restricted-syntax` options of the blocks above it, so a
  // file gets the checks of the last block that matches it.
  {
    files: ['src/lib/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...typesOutsideTypesFile,
        ...constantsOutsideConstantsFile,
      ],
    },
  },
  {
    files: ['src/lib/**/types.ts'],
    rules: { 'no-restricted-syntax': ['error', ...valuesInTypesFile] },
  },
  {
    files: ['src/lib/**/constants.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...typesOutsideTypesFile,
        ...codeInConstantsFile,
      ],
    },
  },
  {
    // Anything not inside a module folder of a known layer, specs included.
    files: ['src/lib/**/*.ts'],
    ignores: ['src/lib/{core,database,resource}/*/**'],
    rules: { 'no-restricted-syntax': ['error', ...fileOutsideModuleFolder] },
  },
  {
    files: ['src/lib/core/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-imports': ['error', coreImports] },
  },
  {
    files: ['src/lib/database/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-imports': ['error', databaseImports] },
  },
];

export default eslintConfig;
