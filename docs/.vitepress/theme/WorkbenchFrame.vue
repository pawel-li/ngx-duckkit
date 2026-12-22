<script setup lang="ts">
// Shows apps/workbench, which `nx build workbench` puts in docs/public/workbench. It is a frame,
// not a <LiveExample>, because Tailwind and the docs' own styles would change each other.
import { useData, withBase } from 'vitepress';
import { computed } from 'vue';

const { isDark } = useData();
const page = withBase('/workbench/index.html');
const url = computed(() => `${page}?look=${isDark.value ? 'dark' : 'light'}`);
</script>

<template>
  <ClientOnly>
    <iframe
      class="workbench-frame"
      :src="url"
      title="SQL workbench"
      loading="lazy"
    ></iframe>
  </ClientOnly>
  <p><a :href="page" target="_blank">Open it on a page of its own</a></p>
</template>

<style scoped>
.workbench-frame {
  width: 100%;
  height: 640px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 0.75rem;
}
</style>
