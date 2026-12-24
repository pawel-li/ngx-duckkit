import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MarkdownRenderer } from 'vitepress';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Turns `<Example name="guide/orders" />` into a card with two tabs: the code, and the same code
 * running. The code is read from the file that runs, so the two cannot differ.
 *
 * - `name`: the file in `apps/demo/src/app`, without `.ts`.
 * - `live`: opens on the running version.
 * - `files`: more files to show, from the same folder, separated by spaces. They come after the
 *   first one, or in the order given when it is among them.
 * - `region`: the part to show first, between `// #region docs` and `// #endregion docs` unless
 *   it has another name. It can be in several pieces. The rest of the file is one click away.
 *   Without such a part, the whole file shows.
 * - `app="workbench"`: takes the files from `apps/workbench`, and runs that app in a frame.
 *
 * The build fails when a file is missing, or when nothing runs it.
 */
export function examples(md: MarkdownRenderer): void {
  md.core.ruler.after('block', 'examples', (state) => {
    state.tokens = state.tokens.flatMap((token) => {
      const tag = /^<Example\s([^>]*)\/>\s*$/.exec(token.content);
      if (!token.type.startsWith('html_') || !tag) return token;

      const attrs = Object.fromEntries(
        Array.from(tag[1].matchAll(/([\w-]+)(?:="([^"]*)")?/g), (match) => [
          match[1],
          match[2] ?? '',
        ]),
      );
      const { name, app = 'demo', region = 'docs' } = attrs;
      const folder = posix.join('apps', app, 'src/app', posix.dirname(name));
      const file = `${posix.basename(name)}.ts`;
      const listed = attrs['files']?.split(' ') ?? [];
      const files = listed.includes(file) ? listed : [file, ...listed];
      if (app === 'demo') assertRuns(name);

      const html = (content: string) =>
        Object.assign(new state.Token('html_block', '', 0), {
          content: `${content}\n`,
        });
      const slot = (id: string, language: string, code: string) => [
        html(`<template #${id}>`),
        Object.assign(new state.Token('fence', 'code', 0), {
          info: language,
          markup: '```',
          content: code,
        }),
        html('</template>'),
      ];

      const sources = files.map((file) => {
        const path = join(REPO, folder, file);
        if (!existsSync(path)) {
          throw new Error(
            `<Example name="${name}" />: there is no ${folder}/${file}.`,
          );
        }
        // Tells the dev server to render the page again when the file changes.
        state.env.includes?.push(path);
        return readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
      });
      const part = partOf(sources[0], region);
      if (!part && attrs['region']) {
        throw new Error(`${folder}/${files[0]} has no region "${region}".`);
      }

      return [
        html(
          `<Example name="${name}" folder="${folder}" files="${files.join(' ')}"${
            app === 'demo' ? '' : ` app="${app}"`
          }${'live' in attrs ? ' live' : ''}>`,
        ),
        ...(part ? slot('part', part.language, part.code) : []),
        ...files.flatMap((file, i) =>
          slot(
            `file-${i}`,
            extname(file).slice(1),
            sources[i].replace(MARKER, ''),
          ),
        ),
        html('</Example>'),
      ];
    });
  });
}

/** Fails when apps/demo does not know the example, which would show only once someone runs it. */
function assertRuns(name: string): void {
  const main = join(REPO, 'apps/demo/src/main.ts');
  if (!readFileSync(main, 'utf8').includes(`import('./app/${name}')`)) {
    throw new Error(`Add "${name}" to EXAMPLES in apps/demo/src/main.ts.`);
  }
}

const MARKER = /^[ \t]*(?:\/\/|<!--) #(?:end)?region\b.*\n/gm;

/** The code between the markers of a region, without the indentation that its lines share. */
function partOf(source: string, region: string) {
  // In a template, the markers are HTML comments.
  const pieces = source.matchAll(
    new RegExp(
      `^ *(//|<!--) #region ${region}\\b.*\\n([^]*?)^ *(?://|<!--) #endregion ${region}\\b`,
      'gm',
    ),
  );
  const parts = Array.from(pieces, ([, marker, piece]) => {
    const code = piece.replace(MARKER, '');
    const indents = code.match(/^ *(?=\S)/gm) ?? [];
    const shared = Math.min(...indents.map((indent) => indent.length));
    return {
      language: marker === '//' ? 'ts' : 'html',
      code: code.replace(new RegExp(`^ {${shared}}`, 'gm'), ''),
    };
  });
  return parts.length > 0
    ? {
        language: parts[0].language,
        code: parts.map(({ code }) => code).join(''),
      }
    : undefined;
}
