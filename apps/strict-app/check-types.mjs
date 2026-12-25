// Compiles this app, and checks the types of the published libraries with it, as an app does that
// has `skipLibCheck: false`. Not `tsc`, as that also fails for what is not ours: the types of
// DuckDB-WASM need @types/emscripten, which it does not install.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const config = join(dirname(fileURLToPath(import.meta.url)), 'tsconfig.json');
const { fileNames, options, errors } = ts.getParsedCommandLineOfConfigFile(
  config,
  { noEmit: true, skipLibCheck: false, skipDefaultLibCheck: true },
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    },
  },
);
const program = ts.createProgram(fileNames, options);
const ours = [...errors, ...ts.getPreEmitDiagnostics(program)].filter(
  ({ file }) => !file?.fileName.includes('/node_modules/'),
);
if (ours.length > 0) {
  console.error(
    ts.formatDiagnosticsWithColorAndContext(ours, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getNewLine: () => '\n',
    }),
  );
  process.exitCode = 1;
}
