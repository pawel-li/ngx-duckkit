// Records the clip on the home page and in README.md: someone writes SQL in the live example
// `components/checked-rows`, with its code next to it. Run it again when their look changes:
//
//   npm run build:docs
//   npm run preview:docs                      # in a second terminal
//   node docs/.vitepress/record-clip.mjs      # takes another address of the docs, too
//
// It takes a picture after each step, and gives it the time that the step has in the clip. So the
// clip is smooth on a slow machine too. It needs `ffmpeg`, and `img2webp` from libwebp.
import { chromium } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const SITE = process.argv[2] ?? 'http://localhost:4173/ngx-duckkit';
const CLIPS = fileURLToPath(new URL('../public/clips', import.meta.url));
/** Makes 1920 x 1008 pixels, the shape that other apps want for the picture of a link. */
const SIZE = { width: 1080, height: 567 };
const SCALE = 16 / 9;
const FPS = 30;

/** The card of the example over the whole page: its code on the left, and what runs on the right. */
const STAGE = `
  .example:has(#pointer) {
    position: fixed; inset: 0; z-index: 100; display: grid;
    grid-template-columns: 512px 1fr; margin: 0; border: 0; border-radius: 0;
  }
  .example:has(#pointer) :is(.bar, .more) { display: none; }
  .example:has(#pointer) :is(.code, .live) { display: block !important; }
  .example:has(#pointer) .code { border-right: 1px solid var(--vp-c-divider); }
  .example:has(#pointer) .code pre { padding-block: 24px; }
  .example:has(#pointer) .live-example { padding: 28px; font-size: 15px; }
  .line.broken {
    display: inline-block; margin-inline: -6px; padding-inline: 6px;
    border-radius: 4px; background: var(--vp-c-danger-soft);
  }
  .cm-cursorLayer { animation: none !important; }
  #pointer {
    position: fixed; z-index: 101; width: 22px; pointer-events: none;
    filter: drop-shadow(0 1px 2px rgb(0 0 0 / 35%));
  }`;
const POINTER = `<svg id="pointer" viewBox="0 0 22 30"><path fill="#111" stroke="#fff"
  stroke-width="1.6" stroke-linejoin="round" d="M2 2v21l5.2-4.8 3.6 8.4 4-1.7-3.6-8.2h7.1z"/></svg>`;

const exec = promisify(execFile);
const browser = await chromium.launch();
mkdirSync(CLIPS, { recursive: true });
try {
  await Promise.all(['light', 'dark'].map(record));
} finally {
  await browser.close();
}

async function record(colorScheme) {
  const folder = mkdtempSync(join(tmpdir(), `clip-${colorScheme}-`));
  try {
    const page = await browser.newPage({
      viewport: SIZE,
      deviceScaleFactor: SCALE,
      colorScheme,
    });
    page.setDefaultTimeout(15_000);
    await page.goto(`${SITE}/components/sql-editor`);
    const frames = await act(page, folder);
    await encode(frames, folder, join(CLIPS, `sql-editor-${colorScheme}`));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Plays the scene. Gives the pictures, each with how many frames it stays. */
async function act(page, folder) {
  const frames = [];
  const pointer = { x: 760, y: 430 };
  let before;

  const shoot = async (count) => {
    // What the last step changed is on the screen after two frames.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const picture = await page.screenshot({
      caret: 'initial',
      animations: 'disabled',
    });
    if (before?.equals(picture)) return void (frames.at(-1).count += count);
    before = picture;
    const file = join(folder, `${String(frames.length).padStart(4, '0')}.png`);
    writeFileSync(file, picture);
    frames.push({ file, count });
  };
  const wait = (seconds) => shoot(Math.round(seconds * FPS));

  const place = async ({ x, y }) => {
    Object.assign(pointer, { x, y });
    await page.mouse.move(x, y);
    await page.evaluate(
      ([x, y]) => {
        document.getElementById('pointer').style.translate = `${x}px ${y}px`;
      },
      [x, y],
    );
  };
  const moveTo = async (to) => {
    const from = { ...pointer };
    const steps = 13;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const eased = t * t * (3 - 2 * t);
      await place({
        x: from.x + (to.x - from.x) * eased,
        y: from.y + (to.y - from.y) * eased,
      });
      await shoot(1);
    }
  };
  const type = async (text) => {
    for (const [i, letter] of [...text].entries()) {
      // The suggestions for a word close with it. Enter would take one.
      if (/\W/.test(letter)) await page.keyboard.press('Escape');
      await page.keyboard.type(letter);
      // Now and then a little slower, as people type.
      await shoot(i % 3 === 2 ? 2 : 1);
    }
  };

  const card = page.getByRole('group', { name: 'Example checked-rows.ts' });
  await card.scrollIntoViewIfNeeded();
  const editor = card.getByRole('textbox');
  await editor.waitFor();
  await card.evaluate((it, svg) => {
    it.insertAdjacentHTML('beforeend', svg);
  }, POINTER);
  await page.addStyleTag({ content: STAGE });
  await editor.fill('');
  await editor.focus();
  await place(pointer);

  const run = async (seen) => {
    const button = await card
      .getByRole('button', { name: 'Run' })
      .boundingBox();
    await moveTo({
      x: button.x + button.width * 0.6,
      y: button.y + button.height * 0.6,
    });
    await page.mouse.down();
    await shoot(3);
    await page.mouse.up();
    await seen.waitFor();
  };
  /** Selects a part of the text in the editor, as a drag over it does. */
  const select = async (text) => {
    const box = await editor.evaluate((it, text) => {
      const walker = document.createTreeWalker(it, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let all = '';
      while (walker.nextNode()) {
        nodes.push({ node: walker.currentNode, from: all.length });
        all += walker.currentNode.data;
      }
      const at = (index) => {
        const { node, from } = nodes.findLast((it) => it.from <= index);
        return [node, index - from];
      };
      const start = all.indexOf(text);
      const range = document.createRange();
      range.setStart(...at(start));
      range.setEnd(...at(start + text.length));
      const { left, right, top, height } = range.getBoundingClientRect();
      return { left, right, y: top + height / 2 };
    }, text);
    await moveTo({ x: box.left + 1, y: box.y });
    await page.mouse.down();
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      await place({
        x: box.left + 1 + ((box.right - box.left) * i) / steps,
        y: box.y,
      });
      await shoot(1);
    }
    await page.mouse.up();
    await shoot(5);
  };
  const alert = card.getByRole('alert');
  const rule = card.locator('.code .line:visible', { hasText: 'amount:' });

  await wait(0.5);
  await type('SELECT id, regoin, amount - 50 AS amount\nFROM ord');
  await page
    .getByRole('option', { selected: true })
    .filter({ hasText: 'orders' })
    .waitFor();
  await wait(0.6);
  // CodeMirror ignores Enter for 75 ms after a list opens.
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await wait(0.2);
  await type('\nLIMIT 5');
  await page.keyboard.press('Escape');
  await wait(0.3);

  // DuckDB marks the mistake.
  await run(alert.filter({ hasText: 'regoin' }));
  await wait(2.4);
  await select('regoin');
  await type('region');
  await page.keyboard.press('Escape');
  await wait(0.3);

  // Now the SQL is right, but a row breaks a rule of the schema.
  await run(alert.filter({ hasText: 'Too small' }));
  await rule.evaluate((it) => it.classList.add('broken'));
  await wait(3.4);
  frames.at(-1).poster = true;
  await select(' - 50 AS amount');
  await page.keyboard.press('Delete');
  await wait(0.4);

  await run(card.getByRole('status').filter({ hasText: 'Every row' }));
  await rule.evaluate((it) => it.classList.remove('broken'));
  await wait(2.8);
  return frames;
}

async function encode(frames, folder, to) {
  const seconds = frames.reduce((sum, { count }) => sum + count, 0) / FPS;
  const ffmpeg = (...args) => exec('ffmpeg', ['-v', 'error', '-y', ...args]);

  const list = join(folder, 'frames.txt');
  const line = ({ file, count }) => `file '${file}'\nduration ${count / FPS}`;
  // Some versions of ffmpeg ignore the duration of the last picture, so it comes twice. With the
  // others, `-t` cuts what is too much.
  writeFileSync(
    list,
    [...frames.map(line), `file '${frames.at(-1).file}'`].join('\n'),
  );
  const poster = frames.find((it) => it.poster).file;
  await Promise.all([
    ffmpeg(
      ...['-f', 'concat', '-safe', '0', '-i', list, '-an'],
      ...['-vf', `fps=${FPS},scale=out_color_matrix=bt709,format=yuv420p`],
      ...['-c:v', 'libx264', '-preset', 'veryslow', '-tune', 'animation'],
      ...['-crf', '23', '-colorspace', 'bt709', '-color_primaries', 'bt709'],
      ...['-color_trc', 'bt709', '-movflags', '+faststart'],
      ...['-t', String(seconds), `${to}.mp4`],
    ),
    ffmpeg(
      ...['-i', poster, '-vf'],
      ...['split[a][b];[a]palettegen[p];[b][p]paletteuse', `${to}.png`],
    ),
    // For README.md, as GitHub does not play a video from the repository.
    exec('img2webp', [
      ...['-loop', '0', '-min_size', '-mixed', '-q', '70', '-m', '4'],
      ...frames.flatMap(({ file, count }) => [
        ...['-d', String(Math.round((count * 1000) / FPS)), file],
      ]),
      ...['-o', `${to}.webp`],
    ]),
  ]);
  console.log(`${to}: ${frames.length} pictures, ${seconds.toFixed(1)} s`);
}
