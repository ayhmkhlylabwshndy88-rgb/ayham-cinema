import { expect, test } from '@playwright/test';
import { closeQuietly, loadFixtureOnHost, newContext } from './helpers';

test.describe.serial('AYHAM CINEMA — bilingual RTL UI, Arabic errors and responsive layout', () => {
  test('switches to Arabic RTL, keeps the choice after reload and shows Arabic validation errors', async ({ browser }) => {
    const context = await newContext(browser);
    const page = await context.newPage();
    try {
      await page.goto('/#/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
      await expect(page.getByTestId('create-submit')).toContainText('Create private cinema');

      await page.getByTestId('lang-ar').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.locator('body')).toContainText('فيلمك.');
      await expect(page.getByTestId('create-submit')).toContainText('إنشاء السينما الخاصة');

      // Empty name -> clear Arabic validation message.
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('form-error')).toContainText('أدخل اسماً');

      // Too-short password -> clear Arabic validation message.
      await page.getByTestId('create-name').fill('أيهام');
      await page.getByTestId('create-password').fill('abc');
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('form-error')).toContainText('4 أحرف على الأقل');

      // The language choice survives a full reload.
      await page.reload();
      await expect(page.getByTestId('tab-create')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      // Switching back to English restores LTR and English copy.
      await page.getByTestId('lang-en').click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
      await expect(page.getByTestId('create-submit')).toContainText('Create private cinema');
    } finally {
      await closeQuietly(context);
    }
  });

  test('Arabic room UI shows Arabic media-source errors and still loads a real local file in RTL', async ({ browser }) => {
    const context = await newContext(browser);
    const page = await context.newPage();
    try {
      await page.goto('/#/');
      await page.getByTestId('lang-ar').click();
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      await page.getByTestId('create-name').fill('أيهام');
      await page.getByTestId('create-title').fill('ليلة سينما');
      await page.getByTestId('create-password').fill('cinema-pass-1');
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-role', 'host');
      await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      // Source panel is shown in Arabic; submit an invalid URL and check the Arabic error.
      await expect(page.getByTestId('source-tab-url')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('source-tab-url').click();
      await page.getByTestId('url-input').fill('not a valid url');
      await page.getByTestId('url-load').click();
      await expect(page.getByTestId('source-error')).toBeVisible({ timeout: 20_000 });
      const message = page.getByTestId('source-error-message');
      await expect(message).toContainText('ليس رابطاً صالحاً');
      // Arabic text, not the raw internal error code.
      await expect(message).not.toContainText('INVALID_URL');
      // Arabic error copy is rendered right-to-left inside the RTL document.
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      // A real local file still loads and captures correctly while the UI is Arabic/RTL.
      await page.getByTestId('source-tab-file').click();
      await loadFixtureOnHost(page);
      await expect(page.getByTestId('host-player')).toHaveAttribute('data-playback-status', 'paused');
      await expect(page.getByTestId('host-tracks')).toContainText('1');
    } finally {
      await closeQuietly(context);
    }
  });

  test('landing and joined room remain usable on a 390px mobile viewport without horizontal overflow', async ({ browser }) => {
    const context = await newContext(browser);
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/#/');
      await expect(page.getByTestId('tab-create')).toBeVisible();
      await expect(page.getByTestId('create-submit')).toBeVisible();
      const landingOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(landingOverflow.scrollWidth, JSON.stringify(landingOverflow)).toBeLessThanOrEqual(
        landingOverflow.innerWidth + 1,
      );
      // The create form must not be pushed off-screen.
      const submitBox = await page.getByTestId('create-submit').boundingBox();
      expect(submitBox).not.toBeNull();
      expect(submitBox!.x).toBeGreaterThanOrEqual(0);
      expect(submitBox!.x + submitBox!.width).toBeLessThanOrEqual(391);

      await page.getByTestId('create-name').fill('Mobile Host');
      await page.getByTestId('create-password').fill('cinema-pass-1');
      await page.getByTestId('create-submit').click();
      await expect(page.getByTestId('room-page')).toHaveAttribute('data-phase', 'joined', { timeout: 30_000 });
      await expect(page.getByTestId('host-player')).toBeVisible();
      const roomOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(roomOverflow.scrollWidth, JSON.stringify(roomOverflow)).toBeLessThanOrEqual(roomOverflow.innerWidth + 1);
      await expect(page.getByTestId('leave-room')).toBeVisible();
    } finally {
      await closeQuietly(context);
    }
  });
});
