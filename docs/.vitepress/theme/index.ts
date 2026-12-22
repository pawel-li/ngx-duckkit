import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import LiveExample from './LiveExample.vue';
import WorkbenchFrame from './WorkbenchFrame.vue';
import './style.css';
import './live-example.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('LiveExample', LiveExample);
    app.component('WorkbenchFrame', WorkbenchFrame);
  },
} satisfies Theme;
