import type { NodeBuiltins, NodeProcess } from './types';

/** Node's `process`. Throws in a browser, which has none. */
export function nodeProcess(): NodeProcess {
  const { process } = globalThis as unknown as {
    process?: NodeProcess | undefined;
  };
  if (!process?.getBuiltinModule)
    throw new Error(
      '[ngx-duckkit] provideDuckDBTesting() runs in Node. In tests that run in a browser, use provideDuckDB() or provideDuckDBStub().',
    );
  return process;
}

/**
 * One of Node's own modules, reached at run time. The Angular test builder bundles specs for the
 * browser, so it would try to resolve an `import`.
 */
export function nodeBuiltin<K extends keyof NodeBuiltins>(
  id: K,
): NodeBuiltins[K] {
  const process = nodeProcess();
  return (
    process.getBuiltinModule as NonNullable<typeof process.getBuiltinModule>
  )(id);
}
