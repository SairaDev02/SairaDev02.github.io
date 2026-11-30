// Characterization of Preview (which Asset is shown) before it becomes an explicit state
// machine. These pin today's behaviour, including two live bugs (P1, P2). Fixture order:
// A-01..A-04 = board rows data-asset 0..3.
import type { Page } from '@playwright/test';
import { expect, test } from './test';

const row = (page: Page, i: number) => page.locator(`[data-asset="${i}"]`);
const tagEl = (page: Page, tag: string) => page.locator(`[data-sensor-tag="${tag}"]`);
const card = (page: Page) => page.locator('[data-sensor-card]');

async function markerOf(page: Page, tag: string) {
  const el = tagEl(page, tag);
  await expect(el).toBeVisible({ timeout: 15_000 });
  const b = (await el.boundingBox())!;
  return { x: b.x - 8, y: b.y + b.height / 2 };
}

/** A point inside the frame that holds no marker: its top-right corner area. */
async function bareGround(page: Page) {
  const frame = (await page.locator('[data-sensor-frame]').boundingBox())!;
  return { x: frame.x + frame.width - 6, y: frame.y + 6 };
}

async function expectPreviewed(page: Page, expected: boolean[]) {
  for (let i = 0; i < expected.length; i++) {
    await expect(row(page, i)).toHaveAttribute('data-previewed', String(expected[i]));
  }
}

const stubOpen = (page: Page) =>
  page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { openCalls: string[] }).openCalls = calls;
    Object.defineProperty(window, 'open', {
      configurable: true,
      writable: true,
      value: (url: string) => (calls.push(url), { opener: 'untouched' }),
    });
  });
const openCalls = (page: Page) => page.evaluate(() => (window as unknown as { openCalls: string[] }).openCalls);

const activeAsset = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-asset') ?? null);

test.describe('pin: preview (desktop)', () => {
  test.beforeEach(async ({ page, isMobile }) => {
    test.skip(isMobile, 'pointer and focus pins are desktop only');
    await page.goto('/');
    await expect(tagEl(page, 'A-01')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-sensor-frame][data-ready]')).toBeAttached();
    await expect.poll(() => page.locator('[data-sensor-frame] canvas').getAttribute('data-frames')).not.toBeNull();
  });

  test('pin: row to view hands the Preview from row 1 to Asset A-03', async ({ page }) => {
    await row(page, 1).hover();
    await expect(row(page, 1)).toHaveAttribute('data-previewed', 'true');
    // Hovering the row may have scrolled the page; the view's markers must be on screen to be pointed at.
    await page.evaluate(() => scrollTo(0, 0));
    // The tags are placed by frames still settling: aim again until the view has picked it.
    await expect(async () => {
      const at = await markerOf(page, 'A-03');
      await page.mouse.move(at.x - 3, at.y);
      await page.mouse.move(at.x, at.y);
      await expect(card(page)).toContainText('A-03', { timeout: 3000 });
    }).toPass();
    await expect(card(page)).toBeVisible();
    await expectPreviewed(page, [false, false, true, false]);
  });

  test('pin: view to none by moving to bare ground inside the frame', async ({ page }) => {
    const at = await markerOf(page, 'A-01');
    await page.mouse.move(at.x, at.y);
    await expect(card(page)).toBeVisible();
    await expectPreviewed(page, [true, false, false, false]);
    const bare = await bareGround(page);
    await page.mouse.move(bare.x, bare.y);
    await expect(card(page)).toBeHidden();
    await expectPreviewed(page, [false, false, false, false]);
  });

  test('pin: view to none by leaving the view', async ({ page }) => {
    const at = await markerOf(page, 'A-01');
    await page.mouse.move(at.x, at.y);
    await expect(card(page)).toBeVisible();
    const h = (await page.locator('h1').first().boundingBox())!;
    await page.mouse.move(h.x + 2, h.y + h.height / 2);
    await expect(card(page)).toBeHidden();
    await expectPreviewed(page, [false, false, false, false]);
  });

  test('pin: P1 a hovered row leaving clears the Preview while another row keeps focus', async ({ page }) => {
    await row(page, 0).focus();
    await expect(row(page, 0)).toHaveAttribute('data-previewed', 'true');
    await row(page, 1).hover();
    await expect(row(page, 1)).toHaveAttribute('data-previewed', 'true');
    await page.mouse.move(5, 5);
    await expectPreviewed(page, [false, false, false, false]);
    await expect(card(page)).toBeHidden();
    expect(await activeAsset(page)).toBe('0');
  });

  test('pin: P1 recovery, blur and refocus of row 0 previews it again', async ({ page }) => {
    await row(page, 0).focus();
    await row(page, 1).hover();
    await page.mouse.move(5, 5);
    await expectPreviewed(page, [false, false, false, false]);
    await row(page, 0).blur();
    await row(page, 0).focus();
    await expect(row(page, 0)).toHaveAttribute('data-previewed', 'true');
  });

  test('pin: P3 blur of a focused row clears a Preview the pointer still holds', async ({ page }) => {
    await row(page, 1).hover();
    await expect(row(page, 1)).toHaveAttribute('data-previewed', 'true');
    await row(page, 0).evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await expectPreviewed(page, [true, false, false, false]);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await expectPreviewed(page, [false, false, false, false]);
    await expect(card(page)).toBeHidden();
  });

  test('pin: P2 view pointer clears a Preview that a row focus took over', async ({ page }) => {
    const at = await markerOf(page, 'A-01');
    await page.mouse.move(at.x, at.y);
    await expect(card(page)).toBeVisible();
    await row(page, 2).evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await expect(row(page, 2)).toHaveAttribute('data-previewed', 'true');
    const bare = await bareGround(page);
    await page.mouse.move(bare.x, bare.y);
    await expectPreviewed(page, [false, false, false, false]);
    await expect(card(page)).toBeHidden();
    expect(await activeAsset(page)).toBe('2');
  });
});

test.describe('pin: preview (touch)', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test('pin: a second tap on another Asset moves the Preview and opens nothing', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'touch only');
    await stubOpen(page);
    await page.goto('/');
    let at = await markerOf(page, 'A-01');
    await page.touchscreen.tap(at.x, at.y);
    await expectPreviewed(page, [true, false, false, false]);
    at = await markerOf(page, 'A-02');
    await page.touchscreen.tap(at.x, at.y);
    await expectPreviewed(page, [false, true, false, false]);
    expect(await openCalls(page)).toEqual([]);
  });
});
