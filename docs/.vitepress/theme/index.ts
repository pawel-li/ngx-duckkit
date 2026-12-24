import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import Example from './Example.vue';
import Layout from './Layout.vue';
import './style.css';
import './live-example.css';

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component('Example', Example);
  },
} satisfies Theme;
