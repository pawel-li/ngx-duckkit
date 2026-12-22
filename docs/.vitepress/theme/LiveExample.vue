<script setup lang="ts">
// Runs one of the Angular components from apps/demo inside a docs page. `nx build demo` puts them
// in docs/public/live, as a module that exports mount().
import { withBase } from 'vitepress';
import { onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{ name: string }>();

const frame = ref<HTMLElement>();
const state = ref<'loading' | 'ready' | 'failed'>('loading');
let observer: IntersectionObserver | undefined;
let unmount: (() => void) | undefined;
let left = false;

async function start(container: HTMLElement) {
  try {
    // A full URL, as Vite's dev server refuses to import a path in public/.
    const url = new URL(withBase('/live/main.js'), location.href).href;
    const { mount } = await import(/* @vite-ignore */ url);
    if (left) return;
    // Angular gets an element of its own, which Vue knows nothing about.
    const host = container.appendChild(document.createElement('div'));
    unmount = await mount(props.name, host);
    if (left) unmount?.();
    state.value = 'ready';
  } catch (error) {
    console.error(error);
    state.value = 'failed';
  }
}

onMounted(() => {
  const container = frame.value;
  if (!container) return;
  // DuckDB is a large download, so wait until the reader gets here.
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer?.disconnect();
    void start(container);
  });
  observer.observe(container);
});

onBeforeUnmount(() => {
  left = true;
  observer?.disconnect();
  unmount?.();
});
</script>

<template>
  <div class="live-example" role="region" aria-label="Live example">
    <p v-if="state === 'loading'" class="label">Loading the example…</p>
    <p v-else-if="state === 'failed'" class="notice error">
      The example did not load. Reload the page to try again.
    </p>
    <div ref="frame"></div>
  </div>
</template>
