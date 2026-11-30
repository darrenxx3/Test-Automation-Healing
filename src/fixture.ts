import { test as base, Page, Locator } from '@playwright/test';
import { healLocator } from './ui.healer';
import { captureCallerLocation, handleAutoPatch } from './auto-patcher';

const FAST_TIMEOUT = 3000; //3 detika gagal cepat agar dapat di heal

async function withHeal(
  page: Page,
  selector: string,
  actionType: 'click' | 'fill',
  action: (locator: Locator) => Promise<void>
) {
  // Tangkap lokasi file & baris sebelum masuk ke async call
  const callerLocation = captureCallerLocation();

  const target: Locator = selector.startsWith('page.')
    ? new Function('page', `return ${selector}`)(page)
    : page.locator(selector);

  try {
    await target.waitFor({ state: 'visible', timeout: FAST_TIMEOUT });
    await action(target);
  } catch (originalError: any) {
    const healResult = await healLocator(page, selector, actionType, originalError.message);

    if (!healResult.success || !healResult.newLocator) {
      throw originalError;
    }

    // 1. Jalankan aksi dengan locator baru dari AI
    const healedLocator: Locator = new Function('page', `return ${healResult.newLocator}`)(page);
    await action(healedLocator);

    // 2. Catat saran (mode: suggest) atau langsung ubah kode (mode: apply)
    handleAutoPatch(
      callerLocation,
      selector,
      healResult.newLocator,
      healResult.confidence,
      healResult.reason
    );
  }
}

export const test = base.extend<{
  healPage: {
    click: (selector: string) => Promise<void>;
    fill: (selector: string, value: string) => Promise<void>;
  };
}>({
  healPage: async ({ page }, use) => {
    await use({
      click: (selector: string) => withHeal(page, selector, 'click', (loc) => loc.click()),
      fill: (selector: string, value: string) => withHeal(page, selector, 'fill', (loc) => loc.fill(value)),
    });
  },
});

export { expect } from '@playwright/test';
