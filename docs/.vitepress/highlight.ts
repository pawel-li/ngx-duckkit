import type { MarkdownOptions } from 'vitepress';

/**
 * Colors the SQL in TypeScript: what is in the `sql` tag, and the text that goes to DuckDB
 * itself. Without this, all of it has the one color of a string.
 */
const sqlInTypeScript = {
  name: 'sql-in-typescript',
  scopeName: 'inline.sql-in-typescript',
  injectTo: ['source.ts'],
  injectionSelector: 'L:source.ts -comment -string',
  embeddedLangs: ['sql'],
  patterns: [
    {
      begin:
        '(?:\\b(sql)|(?<=\\b(?:query|prepare)\\())(`)|(`)(?=(?:ALTER|CREATE|DELETE|INSERT|SELECT|UPDATE) )',
      beginCaptures: {
        1: { name: 'entity.name.function.tagged-template.ts' },
        2: { name: 'string.template.ts' },
        3: { name: 'string.template.ts' },
      },
      end: '`',
      endCaptures: { 0: { name: 'string.template.ts' } },
      patterns: [
        { include: 'source.ts#template-substitution-element' },
        // Words of DuckDB that the grammar, which is made for another database, does not know.
        {
          match:
            '(?i)\\b(limit|offset|ilike|using|exclude|replace|date|time|timestamp|interval|asc|desc|if|cast|any_value)\\b',
          name: 'keyword.other.sql',
        },
        { include: 'source.sql' },
      ],
    },
  ],
};

/** Also colors the HTML and the bindings in Angular templates, inside TypeScript or not. */
export const highlighting: Pick<
  MarkdownOptions,
  'languages' | 'languageAlias' | 'theme'
> = {
  // Unlike in VitePress's own choice, every color stands out enough, comments too.
  theme: { light: 'github-light-high-contrast', dark: 'github-dark-default' },
  languages: ['sql', 'angular-ts', 'angular-html', sqlInTypeScript],
  languageAlias: { ts: 'angular-ts', html: 'angular-html' },
};
