import { Page, expect } from '@playwright/test';

/** What the browser tests do with an SQL editor, as a person would. */
export function sqlEditor(page: Page) {
  const content = page.getByRole('textbox', { name: 'SQL' });
  // CodeMirror decides by the platform it sees, which Playwright's devices change.
  const modifier = async () =>
    (await page.evaluate(() => /Mac/.test(navigator.platform)))
      ? 'Meta'
      : 'Control';

  return {
    content,
    error: page.locator('[data-slot=error]').getByText('Error'),
    async type(text: string) {
      await content.click();
      await page.keyboard.press(`${await modifier()}+a`);
      await page.keyboard.press('Delete');
      await page.keyboard.insertText(text);
      await expect(content).toContainText(text.split('\n')[0]);
    },
    async runByKey() {
      await page.keyboard.press(`${await modifier()}+Enter`);
    },
    runByButton: () => page.getByRole('button', { name: 'Run' }).click(),
  };
}
