<script setup lang="ts">
// VitePress's own layout, with a live example next to the title of the home page.
import DefaultTheme from 'vitepress/theme';
import { defineAsyncComponent } from 'vue';

// Loaded on the home page only. It is Markdown, so that `.vitepress/examples.ts` finds it.
const HomeExample = defineAsyncComponent(() => import('./home-example.md'));
</script>

<template>
  <DefaultTheme.Layout>
    <template #home-hero-image>
      <HomeExample class="home-example vp-doc" />
    </template>
  </DefaultTheme.Layout>
</template>
