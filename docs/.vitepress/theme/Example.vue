<script setup lang="ts">
// The card of an example: its code, and the same code running. `.vitepress/examples.ts` fills in
// the code. What runs is a component from apps/demo, which `nx build demo` puts in
// docs/public/live, as a module that exports mount().
import { useData, withBase } from 'vitepress';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  useTemplateRef,
} from 'vue';

const props = defineProps<{
  name: string;
  /** Where the files are in the repository, and their names. */
  folder: string;
  files: string;
  /** Another app than apps/demo, which `nx build` puts in docs/public under this name. */
  app?: string;
  live?: boolean;
}>();
const slots = defineSlots<Record<string, () => unknown>>();

type Tab = 'code' | 'live';
interface Status {
  state: 'idle' | 'loading' | 'ready' | 'error';
  /** How long DuckDB took to start, when it started for this example. */
  seconds?: number;
  message?: string;
}

const id = useId();
// What the reader came for is first: on most pages the code, on the example pages the result.
const tabs: { key: Tab; label: string }[] = props.live
  ? [
      { key: 'live', label: 'Live' },
      { key: 'code', label: 'Code' },
    ]
  : [
      { key: 'code', label: 'Code' },
      { key: 'live', label: 'Live' },
    ];
const tab = ref<Tab>(tabs[0].key);
const tabButtons = useTemplateRef<HTMLButtonElement[]>('tabButtons');

const files = computed(() => props.files.split(' '));
const file = ref(0);
const whole = ref(!slots['part']);

// That app shows in a frame, as its styles and those of the docs would change each other.
const { isDark } = useData();
const page = props.app && withBase(`/${props.app}/index.html`);

/** What the corner of the card leads to: the file, or the other app. */
const link = computed(() => {
  if (tab.value === 'live') return page && { href: page, text: 'Full page' };
  const name = files.value[file.value];
  return {
    href: `https://github.com/pawel-li/ngx-duckkit/blob/main/${props.folder}/${name}`,
    text: files.value.length > 1 ? 'GitHub' : name,
  };
});

const card = useTemplateRef<HTMLElement>('card');
const stage = useTemplateRef<HTMLElement>('stage');
const started = ref(false);
const status = ref<Status>({ state: 'loading' });
/** Off until the example has something to show, so that it does not build up piece by piece. */
const shown = ref(false);
const failed = ref(false);
let observer: IntersectionObserver | undefined;
let unmount: (() => void) | undefined;
let left = false;

const note = computed(() => {
  if (!started.value || page) return undefined;
  const { state, seconds } = status.value;
  if (failed.value || state === 'error') return 'DuckDB is not running';
  if (state === 'loading') return 'Starting DuckDB…';
  if (state === 'idle') return 'Ready';
  return seconds === undefined
    ? 'Running in your browser'
    : `DuckDB started in ${seconds.toFixed(1)} s`;
});

async function start() {
  if (started.value) return;
  started.value = true;
  if (page) return;
  // A full URL, as Vite's dev server refuses to import a path in public/.
  const url = new URL(withBase('/live/main.js'), location.href).href;
  try {
    const { mount } = await import(/* @vite-ignore */ url);
    if (left) return;
    // Angular gets an element of its own, which Vue knows nothing about.
    const host = stage.value!.appendChild(document.createElement('div'));
    unmount = await mount(props.name, host, (next: Status) => {
      status.value = next;
      if (next.state === 'ready' || next.state === 'error') shown.value = true;
    });
    if (left) unmount?.();
    // Some examples send no query before someone clicks.
    setTimeout(() => (shown.value ||= status.value.state !== 'loading'), 100);
  } catch (error) {
    console.error(error);
    failed.value = !(await reload(url));
  }
}

/**
 * Reloads the page, but only once. A deploy removes the files of the one before it, and a tab
 * that was open at the time still asks for them.
 */
async function reload(url: string): Promise<boolean> {
  if (left || history.state?.reloadedFor) return false;
  // This also replaces the main.js in the browser's cache, which names the files that are gone.
  const main = await fetch(url, { cache: 'no-cache' }).catch(() => undefined);
  if (left || !main?.ok) return false;
  // A reload keeps the state of the history entry.
  history.replaceState({ ...history.state, reloadedFor: props.name }, '');
  location.reload();
  return true;
}

function select(next: Tab) {
  tab.value = next;
  if (next === 'live') void start();
}

/** The arrow keys go to the other tab, as in any list of tabs. */
async function onArrow() {
  select(tab.value === 'live' ? 'code' : 'live');
  await nextTick();
  tabButtons.value?.find((it) => it.ariaSelected === 'true')?.focus();
}

onMounted(() => {
  // The reader was at this example when the page had to reload.
  if (history.state?.reloadedFor === props.name) select('live');
  if (!props.live || !card.value) return;
  // DuckDB is a large download, so wait until the reader gets here.
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer?.disconnect();
    void start();
  });
  observer.observe(card.value);
});

onBeforeUnmount(() => {
  left = true;
  observer?.disconnect();
  unmount?.();
});
</script>

<template>
  <div
    ref="card"
    class="example"
    role="group"
    :aria-label="`Example ${files[0]}`"
  >
    <div class="bar">
      <div class="switch" role="tablist" aria-label="Code or live version">
        <button
          v-for="{ key, label } in tabs"
          :id="`${id}-${key}-tab`"
          :key="key"
          ref="tabButtons"
          type="button"
          role="tab"
          :aria-selected="tab === key"
          :aria-controls="`${id}-${key}`"
          :tabindex="tab === key ? 0 : -1"
          @click="select(key)"
          @keydown.left.prevent="onArrow"
          @keydown.right.prevent="onArrow"
        >
          <svg v-if="key === 'live'" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2.5 1.5v9l8-4.5z" fill="currentColor" />
          </svg>
          <svg v-else viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="m4 2.5-3 3.5 3 3.5m4-7 3 3.5-3 3.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          {{ label }}
        </button>
      </div>
      <span
        v-if="tab === 'live' && note"
        class="note"
        role="status"
        :data-state="failed ? 'error' : status.state"
      >
        {{ note }}
      </span>
      <a
        v-else-if="link"
        class="source no-icon"
        :href="link.href"
        target="_blank"
        rel="noreferrer"
      >
        {{ link.text }}
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M4.5 2.5h5v5m0-5-7 7"
            fill="none"
            stroke="currentColor"
            stroke-width="1.25"
          />
        </svg>
      </a>
    </div>

    <div
      v-show="tab === 'code'"
      :id="`${id}-code`"
      class="code"
      role="tabpanel"
      :aria-labelledby="`${id}-code-tab`"
    >
      <div v-if="files.length > 1" class="files">
        <button
          v-for="(name, i) in files"
          :key="name"
          type="button"
          :aria-pressed="file === i"
          @click="file = i"
        >
          {{ name }}
        </button>
      </div>
      <div v-if="slots['part']" v-show="file === 0 && !whole">
        <slot name="part" />
      </div>
      <div
        v-for="(name, i) in files"
        v-show="file === i && (i > 0 || whole)"
        :key="name"
      >
        <slot :name="`file-${i}`" />
      </div>
      <button
        v-if="slots['part'] && file === 0"
        type="button"
        class="more"
        :aria-expanded="whole"
        @click="whole = !whole"
      >
        {{ whole ? 'Show less' : 'Show the whole file' }}
      </button>
    </div>

    <div
      v-show="tab === 'live'"
      :id="`${id}-live`"
      class="live"
      role="tabpanel"
      :aria-labelledby="`${id}-live-tab`"
    >
      <template v-if="page">
        <iframe
          v-if="started"
          :src="`${page}?look=${isDark ? 'dark' : 'light'}`"
          :title="`Example ${name}`"
        ></iframe>
      </template>
      <p v-else-if="failed" class="wait">
        The example did not load. Reload the page to try again.
      </p>
      <p v-else-if="!shown" class="wait">
        <span class="spinner"></span>
        Starting DuckDB. The first time, this downloads about 8&nbsp;MB.
      </p>
      <p v-else-if="status.message" class="wait error">{{ status.message }}</p>
      <div v-show="shown" ref="stage" class="vp-raw"></div>
    </div>
  </div>
</template>

<style scoped>
.example {
  margin: 20px 0;
  overflow: hidden;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
}

.bar {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  padding: 0 12px 0 8px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
  font-size: 13px;
}

.switch {
  display: flex;
  flex-shrink: 0;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  background: var(--vp-c-default-soft);
}

.switch button {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 0 12px;
  border-radius: 6px;
  color: var(--vp-c-text-2);
  font-weight: 500;
  line-height: 26px;
  transition:
    color 0.2s,
    background-color 0.2s;
}

.switch button:hover {
  color: var(--vp-c-text-1);
}

.switch button[aria-selected='true'] {
  background: var(--vp-c-bg);
  box-shadow: 0 1px 2px rgb(0 0 0 / 12%);
  color: var(--vp-c-text-1);
}

.dark .switch button[aria-selected='true'] {
  background: var(--vp-c-default-2);
}

.switch svg,
.source svg {
  flex-shrink: 0;
  width: 11px;
  height: 11px;
}

.switch button:focus-visible,
.files button:focus-visible,
.more:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: -2px;
}

.source,
.note {
  overflow: hidden;
  color: var(--vp-c-text-2);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vp-doc .source {
  display: flex;
  gap: 6px;
  align-items: center;
  color: var(--vp-c-text-2);
  text-decoration: none;
}

.vp-doc .source:hover {
  color: var(--vp-c-brand-1);
}

.note::before {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 7px;
  border-radius: 50%;
  background: var(--vp-c-text-3);
  vertical-align: 1px;
  content: '';
}

.note[data-state='loading']::before {
  background: var(--vp-c-brand-1);
  animation: pulse 1.2s ease-in-out infinite;
}

.note[data-state='ready']::before {
  background: var(--vp-c-success-1);
}

.note[data-state='error']::before {
  background: var(--vp-c-danger-1);
}

@keyframes pulse {
  50% {
    opacity: 0.25;
  }
}

.code {
  background: var(--vp-code-block-bg);
}

.code :deep(div[class*='language-']) {
  margin: 0;
  border-radius: 0;
}

/* The name of the file says it already. */
.code :deep(.lang) {
  display: none;
}

.files {
  display: flex;
  overflow-x: auto;
  padding: 0 12px;
  box-shadow: inset 0 -1px var(--vp-c-divider);
}

.files button {
  position: relative;
  padding: 0 12px;
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 40px;
  white-space: nowrap;
}

.files button:hover,
.files button[aria-pressed='true'] {
  color: var(--vp-c-text-1);
}

.files button[aria-pressed='true']::after {
  position: absolute;
  right: 8px;
  bottom: 0;
  left: 8px;
  height: 2px;
  border-radius: 2px;
  background: var(--vp-c-brand-1);
  content: '';
}

.more {
  display: block;
  width: 100%;
  border-top: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 36px;
  transition: color 0.2s;
}

.more:hover {
  color: var(--vp-c-brand-1);
}

.wait {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  margin: 0;
  padding: 20px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  line-height: 20px;
}

.wait.error {
  min-height: 0;
  background: var(--vp-c-danger-soft);
  color: var(--vp-c-danger-1);
}

/* Unless the example shows it itself. */
.live:has([role='alert']) .wait.error {
  display: none;
}

iframe {
  display: block;
  width: 100%;
  height: 640px;
  border: 0;
}

.spinner {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  border: 2px solid var(--vp-c-default-soft);
  border-top-color: var(--vp-c-brand-1);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    rotate: 1turn;
  }
}

/* To the edges of a phone's screen, as VitePress does with code. */
@media (max-width: 639px) {
  .example {
    margin-right: -24px;
    margin-left: -24px;
    border-right: 0;
    border-left: 0;
    border-radius: 0;
  }

  .bar {
    padding-right: 24px;
    padding-left: 16px;
  }
}
</style>
