// Characterization of the theme setting before it becomes an explicit state machine. Pins
// today's behaviour, including the live bug T1 (two quick choices leave the page stale).
import type { Page } from '@playwright/test';
import { expect, test } from './test';

const group = (page: Page) => page.getByRole('group', { name: 'Colour theme' });
const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);

test('pin: T1 a Light choice made right after a Dark choice leaves the page dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.goto('/');
  await expect(group(page).getByRole('radio', { name: 'System' })).toBeChecked();
  await page.evaluate(() => {
    const pick = (value: string) => {
      const radio = document.querySelector<HTMLInputElement>(`input[name="theme"][value="${value}"]`)!;
      radio.checked = true;
      radio.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick('dark');
    pick('light');
  });
  await page.waitForTimeout(500);
  expect(await themeOf(page)).toBe('dark');
  await expect(group(page).getByRole('radio', { name: 'Light' })).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
});

for (const scheme of ['dark', 'light'] as const) {
  test(`pin: an unknown stored value is read as System (${scheme} device)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript(() => localStorage.setItem('theme', 'sepia'));
    await page.goto('/');
    expect(await themeOf(page)).toBe(scheme);
    await expect(group(page).getByRole('radio', { name: 'System' })).toBeChecked();
  });
}

test('pin: under reduced motion a choice applies synchronously', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/');
  const synchronous = await page.evaluate(() => {
    const radio = document.querySelector<HTMLInputElement>('input[name="theme"][value="dark"]')!;
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    return document.documentElement.dataset.theme;
  });
  expect(synchronous).toBe('dark');
});
