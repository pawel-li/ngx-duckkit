<script setup lang="ts">
// A recording without sound, in the colors of the page. It plays while people see it, unless they
// paused it or want less motion. `.vitepress/record-clip.mjs` makes the files.
import { useData, withBase } from 'vitepress';
import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue';

const props = defineProps<{
  /** The files in docs/public/clips, without the colors and the extension. */
  name: string;
  /** What it shows, for people who cannot see it. */
  label: string;
}>();

const { isDark } = useData();
const video = useTemplateRef<HTMLVideoElement>('video');
/** Not on the server, which does not know the colors. */
const file = ref<string>();
let observer: IntersectionObserver | undefined;

onMounted(() => {
  const element = video.value!;
  let seen = false;
  let plays = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const play = () => {
    if (seen && plays) element.play().catch(() => undefined);
  };

  watch(
    isDark,
    async (dark) => {
      if (seen) plays = !element.paused;
      file.value = withBase(`/clips/${props.name}-${dark ? 'dark' : 'light'}`);
      await nextTick();
      play();
    },
    { immediate: true },
  );

  observer = new IntersectionObserver(
    (entries) => {
      if (seen) plays = !element.paused;
      seen = entries.at(-1)!.intersectionRatio >= 0.5;
      if (seen) play();
      else element.pause();
    },
    { threshold: 0.5 },
  );
  observer.observe(element);
});

onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <video
    ref="video"
    class="clip"
    :src="file && `${file}.mp4`"
    :poster="file && `${file}.png`"
    :aria-label="label"
    width="1920"
    height="1008"
    preload="none"
    controls
    loop
    muted
    playsinline
  ></video>
</template>

<style scoped>
.clip {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1920 / 1008;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-alt);
  box-shadow: var(--vp-shadow-3);
}

/* As wide as the phone, like the examples. */
@media (max-width: 639px) {
  .clip {
    width: calc(100% + 48px);
    max-width: none;
    margin-inline: -24px;
    border-inline: 0;
    border-radius: 0;
  }
}
</style>
