import nx from '@nx/eslint-plugin';
import baseConfig, { optionalWithoutUndefined } from '../../eslint.config.mjs';

// Layout of src/lib: three layers, each holding one folder per module
// (src/lib/<layer>/<name>/<name>.ts), with the module's types in types.ts and its constants in
// constants.ts next to it. A layer imports only from the layers below it:
//
//   resource/   what components call (sqlResource)
//   database/   DuckDB-WASM inside Angular (DuckDB service, instantiate)
//   core/       plain TypeScript: no Angular, no DuckDB-WASM (sql tag, rows)
//
// The folders of database/ have an order too, so that they never need each other in a circle: each
// one imports only from those before it in this list. Put a new one where it belongs.
//
// Specs are exempt from the declaration and import rules.

const DATABASE_FOLDERS = [
  // What the others build on.
  'errors',
  'log',
  'statements',
  'files',
  'catalog',
  'csv',
  'row-csv',
  // Starting DuckDB, and where it keeps the database.
  'tabs',
  'instantiate',
  'opfs',
  // `tables`: what is known of them, how they load, and what loads them.
  'loads',
  'tables',
  'incremental',
  'from-http',
  // What the service does.
  'to-file',
  'session',
  'refresh',
  'duckdb',
];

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
      'Put each module in its own folder inside a layer: src/lib/{core,database,resource}/<name>/<name>.ts, with types.ts and constants.ts next to it. A folder of database/ also needs its place in DATABASE_FOLDERS, in eslint.config.mjs.',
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

const notFromResource = {
  group: ['**/resource/**'],
  message: 'database/ may import from core/, never from resource/.',
};

/** For each folder of database/, that it imports nothing from the ones after it. */
const databaseImports = DATABASE_FOLDERS.map((folder, i) => {
  const later = DATABASE_FOLDERS.slice(i + 1);
  return {
    files: [`src/lib/database/${folder}/*.ts`],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            notFromResource,
            ...(later.length > 0
              ? [
                  {
                    group: later.map((name) => `**/${name}/*`),
                    message: `${folder}/ comes before this folder in DATABASE_FOLDERS, in eslint.config.mjs, so it must not import from it.`,
                  },
                ]
              : []),
          ],
        },
      ],
    },
  };
});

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
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-syntax': ['error', ...optionalWithoutUndefined] },
  },
  {
    files: ['src/lib/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...optionalWithoutUndefined,
        ...typesOutsideTypesFile,
        ...constantsOutsideConstantsFile,
      ],
    },
  },
  {
    files: ['src/lib/**/types.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...optionalWithoutUndefined,
        ...valuesInTypesFile,
      ],
    },
  },
  {
    files: ['src/lib/**/constants.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...optionalWithoutUndefined,
        ...typesOutsideTypesFile,
        ...codeInConstantsFile,
      ],
    },
  },
  {
    // Anything not inside a module folder of a known layer, specs included.
    files: ['src/lib/**/*.ts'],
    ignores: [
      'src/lib/{core,resource}/*/**',
      `src/lib/database/{${DATABASE_FOLDERS}}/**`,
    ],
    rules: { 'no-restricted-syntax': ['error', ...fileOutsideModuleFolder] },
  },
  {
    files: ['src/lib/core/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-imports': ['error', coreImports] },
  },
  ...databaseImports,
];

export default eslintConfig;
