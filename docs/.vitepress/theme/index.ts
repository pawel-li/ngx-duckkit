import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import Clip from './Clip.vue';
import Example from './Example.vue';
import Layout from './Layout.vue';
import './style.css';
import './live-example.css';

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app, router }) {
    app.component('Clip', Clip);
    app.component('Example', Example);

    if (import.meta.env.SSR) return;
    // VitePress gets a new map when a page is gone, as the site was deployed again. The new page
    // may come with another copy of Vue, which does not know <Example>, so start over with it.
    const map = window.__VP_HASH_MAP__;
    router.onAfterPageLoad = () => {
      if (window.__VP_HASH_MAP__ !== map) location.reload();
    };
  },
} satisfies Theme;

declare global {
  interface Window {
    /** Which file has which page. */
    __VP_HASH_MAP__?: Record<string, string>;
  }
}
