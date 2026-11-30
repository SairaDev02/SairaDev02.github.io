// The frame loop's wiring (render/canvas.ts), one test per input the shell turns into an
// event: still frames until the first input, then a running loop that pauses off screen and
// in a hidden tab, and stays still under reduced motion. Read through data-frames. The
// transitions themselves are checked in frame-loop.core.spec.ts.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './test';

const SETTLE = 600;
const view = (page: Page) => page.locator('[data-sensor-frame] canvas');
const field = (page: Page) => page.locator('canvas[data-field]');
const frames = async (canvas: Locator) => Number((await canvas.getAttribute('data-frames')) ?? 0);

/** Waits for the view to be ready and its first still frame drawn. */
async function ready(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-sensor-frame][data-ready]')).toBeAttached();
  await expect.poll(() => frames(view(page))).toBeGreaterThanOrEqual(1);
}

async function expectConstant(canvas: Locator, page: Page) {
  // Let a frame in flight finish, then watch.
  await page.waitForTimeout(150);
  const before = await frames(canvas);
  await page.waitForTimeout(SETTLE);
  expect(await frames(canvas)).toBe(before);
}

async function expectGrowing(canvas: Locator, page: Page) {
  const before = await frames(canvas);
  await page.waitForTimeout(SETTLE);
  expect(await frames(canvas)).toBeGreaterThanOrEqual(before + 3);
}

/** A page-level wake-up that moves no pointer over the view. */
const wake = (page: Page) => page.evaluate(() => dispatchEvent(new Event('wheel')));

test.describe('frame loop', () => {
  // The loop is the same code at every size, and these tests wait on time: one project is
  // enough (CI-time budget, make-states-explicit step 8).
  test.beforeEach(({ isMobile }) => test.skip(isMobile, 'run once, on desktop'));

  test('before any input only still frames are drawn', async ({ page }) => {
    await ready(page);
    const n = await frames(view(page));
    expect(n).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(SETTLE);
    expect(await frames(view(page))).toBe(n);
  });

  test('after an input frames keep being drawn while the view is on screen', async ({ page }) => {
    await ready(page);
    await wake(page);
    await expectGrowing(view(page), page);
    if (await field(page).count()) await expectGrowing(field(page), page);
  });

  test('scrolling the view off screen pauses the loop and scrolling back resumes it', async ({ page }) => {
    await ready(page);
    await wake(page);
    await expectGrowing(view(page), page);
    // The page is short enough that the view stays on screen at the bottom, so add room below.
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '4000px';
      document.body.append(spacer);
      scrollTo(0, document.documentElement.scrollHeight);
    });
    await expect
      .poll(() => page.locator('[data-sensor-frame]').evaluate((el) => el.getBoundingClientRect().bottom <= 0))
      .toBe(true);
    await expectConstant(view(page), page);
    await page.evaluate(() => scrollTo(0, 0));
    await expectGrowing(view(page), page);
  });

  test('a hidden tab pauses the loop and a visible one resumes it', async ({ page }) => {
    await ready(page);
    await wake(page);
    await expectGrowing(view(page), page);
    const setHidden = (hidden: boolean) =>
      page.evaluate((h) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await setHidden(true);
    await expectConstant(view(page), page);
    await setHidden(false);
    await expectGrowing(view(page), page);
  });

  test('under reduced motion the loop never runs and a pointer move draws a few frames', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a pointer move over the view is desktop only');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ready(page);
    await wake(page);
    await expectConstant(view(page), page);
    const before = await frames(view(page));
    const box = (await page.locator('[data-sensor-frame]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => frames(view(page))).toBeGreaterThan(before);
    const after = await frames(view(page));
    expect(after - before).toBeLessThan(5);
    await expectConstant(view(page), page);
  });
});
