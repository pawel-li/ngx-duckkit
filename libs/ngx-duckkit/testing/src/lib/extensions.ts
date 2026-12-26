import { nodeBuiltin, nodeProcess } from './node';

/** Fetches the URL it is given and writes the body to its output. */
const DOWNLOAD = `fetch(process.argv[1]).then(async (response) => {
  if (!response.ok) throw new Error('HTTP ' + response.status);
  process.stdout.write(new Uint8Array(await response.arrayBuffer()));
}).catch((error) => {
  process.stderr.write(String(error.cause?.message || error.message));
  process.exitCode = 1;
});`;

const DOWNLOAD_TIMEOUT = 30_000;

/** Why the last task could not load an extension. */
let failure: string | undefined;

/**
 * Runs `task` with an `XMLHttpRequest` that DuckDB can load its extensions with, such as the
 * Parquet and JSON readers. DuckDB asks for them in the middle of a query, so it needs an answer
 * at once: jsdom's `XMLHttpRequest` refuses that, and without one DuckDB's own download never
 * returns when there is no network. Only `task` sees it, as nothing else runs until it ends.
 */
export function withExtensions<T>(task: () => T, localDir?: string): T {
  failure = undefined;
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    'XMLHttpRequest',
  );
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    value: createExtensionRequest(localDir),
    configurable: true,
    writable: true,
  });
  try {
    return task();
  } catch (error) {
    // DuckDB's own error only says that the extension is not available.
    throw failure ? new Error(failure, { cause: error }) : error;
  } finally {
    if (original) Object.defineProperty(globalThis, 'XMLHttpRequest', original);
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest');
  }
}

/** Creates the part of `XMLHttpRequest` that DuckDB-WASM calls to load an extension. */
function createExtensionRequest(localDir?: string) {
  return class ExtensionRequest {
    /** Stays 0 when loading fails. Throwing instead would leave DuckDB in the middle of its call. */
    status = 0;
    response: ArrayBuffer | undefined;
    #url = '';

    /** From DuckDB 2 on it reads the bytes as text where there is a `document`, one character each. */
    get responseText(): string {
      const bytes = new Uint8Array(this.response ?? new ArrayBuffer(0));
      let text = '';
      // In parts, as a function takes only so many arguments.
      for (let from = 0; from < bytes.length; from += 0x8000)
        text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
      return text;
    }

    overrideMimeType(): void {
      // `responseText` always gives bytes.
    }

    open(_method: string, url: string): void {
      this.#url = url;
    }

    send(): void {
      try {
        const { buffer, byteOffset, byteLength } = readExtension(
          this.#url,
          localDir,
        );
        this.response = buffer.slice(byteOffset, byteOffset + byteLength);
        this.status = 200;
      } catch (error) {
        failure = `[ngx-duckkit] DuckDB could not load ${this.#url}: ${(error as Error).message}`;
      }
    }
  };
}

/**
 * Reads an extension from `localDir` if present, then from the folder where DuckDB-WASM keeps them
 * in Node, and downloads it first if it is not there.
 */
function readExtension(
  url: string,
  localDir?: string,
): Uint8Array<ArrayBuffer> {
  const fs = nodeBuiltin('fs');
  const { join, resolve } = nodeBuiltin('path');
  // https://extensions.duckdb.org/<version>/<platform>/<name>.duckdb_extension.wasm
  const parts = url.split('/').slice(-4);
  const name = parts[3];
  if (!name?.endsWith('.duckdb_extension.wasm'))
    throw new Error('Node cannot read a URL');

  const [host, version, platform] = parts;
  if (localDir && host && version && platform) {
    const base = resolve(nodeProcess().cwd(), localDir);
    for (const candidate of [
      join(base, version, platform, name),
      join(base, host, version, platform, name),
    ]) {
      if (fs.existsSync(candidate)) return fs.readFileSync(candidate);
    }
  }

  const folder = join(
    nodeBuiltin('os').homedir(),
    '.duckdb/extensions',
    ...parts.slice(0, 3),
  );
  const file = join(folder, name);
  if (fs.existsSync(file)) return fs.readFileSync(file);

  const content = download(url);
  fs.mkdirSync(folder, { recursive: true });
  // Renamed once complete, as spec files that run at the same time read it too.
  const partial = `${file}.${nodeProcess().pid}.${Math.random()}`;
  fs.writeFileSync(partial, content);
  fs.renameSync(partial, file);
  return content;
}

function download(url: string): Uint8Array<ArrayBuffer> {
  const { env, execPath } = nodeProcess();
  const { status, stdout, stderr, error } = nodeBuiltin(
    'child_process',
  ).spawnSync(execPath, ['-e', DOWNLOAD, url], {
    // The test runner's own Node options are not meant for this process.
    env: { ...env, ['NODE_OPTIONS']: '' },
    maxBuffer: 256 * 1024 * 1024,
    timeout: DOWNLOAD_TIMEOUT,
  });
  if (status === 0) return stdout;
  throw error ?? new Error(new TextDecoder().decode(stderr));
}
