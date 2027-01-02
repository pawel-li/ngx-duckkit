import { defineConfig, postcssIsolateStyles } from 'vitepress';
import { examples } from './examples';
import { highlighting } from './highlight';

const SITE = 'https://pawel-li.github.io/ngx-duckkit';

// The live examples in the site are apps/demo and apps/workbench, built into public/live and
// public/workbench.
export default defineConfig({
  title: 'ngx-duckkit',
  description:
    'Run SQL in the browser from Angular: DuckDB-WASM behind the Resource API.',
  base: '/ngx-duckkit/',
  outDir: '../dist/docs',
  cleanUrls: true,
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', href: '/ngx-duckkit/favicon.ico', sizes: '32x32' }],
    [
      'link',
      { rel: 'icon', href: '/ngx-duckkit/logo.svg', type: 'image/svg+xml' },
    ],
  ],
  // What other apps show for a link to a page.
  transformHead: ({ title, description }) => [
    ['meta', { property: 'og:title', content: title }],
    ['meta', { property: 'og:description', content: description }],
    [
      'meta',
      { property: 'og:image', content: `${SITE}/clips/sql-editor-light.png` },
    ],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  markdown: { ...highlighting, config: (md) => void md.use(examples) },
  vite: {
    css: {
      postcss: {
        plugins: [
          // Keeps VitePress's own styles out of the live examples.
          postcssIsolateStyles({ includeFiles: [/base\.css/, /vp-doc\.css/] }),
        ],
      },
    },
  },
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      {
        text: 'Examples',
        link: '/examples/revenue-by-region',
        activeMatch: '/examples/',
      },
      { text: 'Components', link: '/components/', activeMatch: '/components/' },
      { text: 'API', link: '/api' },
      { text: 'Live demo', link: '/demo/' },
    ],
    sidebar: [
      {
        text: 'Start here',
        items: [
          { text: 'Getting started', link: '/guide/getting-started' },
          { text: 'When to use it', link: '/guide/when-to-use' },
          { text: 'Live demo', link: '/demo/' },
        ],
      },
      {
        text: 'Guide',
        items: [
          { text: 'Loading data', link: '/guide/loading-data' },
          { text: 'Keeping data', link: '/guide/persistence' },
          { text: 'Writing queries', link: '/guide/queries' },
          { text: 'Validating rows', link: '/guide/validation' },
          { text: 'Results and types', link: '/guide/results' },
          { text: 'Errors', link: '/guide/errors' },
          { text: 'Testing', link: '/guide/testing' },
          { text: 'Good to know', link: '/guide/good-to-know' },
        ],
      },
      {
        text: 'Components',
        items: [
          { text: 'Overview and styles', link: '/components/' },
          { text: 'SQL editor', link: '/components/sql-editor' },
          { text: 'Schema tree', link: '/components/schema-tree' },
          { text: 'File upload', link: '/components/upload' },
        ],
      },
      {
        text: 'Integrations',
        items: [
          { text: 'NgRx', link: '/guide/ngrx' },
          { text: 'TanStack Query', link: '/guide/tanstack-query' },
          { text: 'Serving DuckDB yourself', link: '/guide/self-hosting' },
        ],
      },
      {
        text: 'Examples',
        items: [
          { text: 'Shared filters', link: '/examples/revenue-by-region' },
          { text: 'Search with pages', link: '/examples/order-search' },
          { text: 'Open a CSV file', link: '/examples/csv-viewer' },
          { text: 'Write, then read again', link: '/examples/notes' },
          { text: 'SQL editor', link: '/examples/sql-editor' },
          { text: 'NgRx store with Zod', link: '/examples/ngrx-zod' },
        ],
      },
      { text: 'API', link: '/api' },
    ],
    outline: [2, 3],
    search: { provider: 'local' },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/pawel-li/ngx-duckkit' },
    ],
    editLink: {
      pattern: 'https://github.com/pawel-li/ngx-duckkit/edit/main/docs/:path',
    },
    footer: { message: 'Released under the MIT License.' },
  },
});
