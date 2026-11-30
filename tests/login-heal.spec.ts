import {test, expect} from '../src/fixture';

const LOGIN_URL = 'https://the-internet.herokuapp.com/login';
const LOGOUT_URL = 'https://the-internet.herokuapp.com/secure';

test.describe('Demo Self-Healing Automation', () => {
    test('TC-01: Login dengan selector RUSAK (Simulasi perubahan DOM/CSS)', async ({ page, healPage }) => {
        await page.goto(LOGIN_URL);
    
        // Selector asli di web adalah '#username', '#password', dan 'button[type="submit"]'
        // Di bawah ini kita sengaja memakai selector yang SALAH/USANG:
        await healPage.fill('input#username', 'tomsmith');
        await healPage.fill('input[name="password"]', 'SuperSecretPassword!');
        await healPage.click('button[type="submit"]');
    
        // Verifikasi login tetap berhasil setelah disembuhkan oleh AI
        await expect(page.getByText('You logged into a secure area!')).toBeVisible();
      });
    
    // test('TC-02: Logout dengan selector RUSAK (Simulasi perubahan DOM/CSS)', async ({ page, healPage }) => {
    //     await page.goto(LOGOUT_URL);
    
    //     // Selector asli di web adalah '#username', '#password', dan 'button[type="submit"]'
    //     // Di bawah ini kita sengaja memakai selector yang SALAH/USANG:
    //     await healPage.click('#btn-logout-122344');
    
    //     // Verifikasi login tetap berhasil setelah disembuhkan oleh AI
    //     await expect(page.getByText('You logged into a secure area!')).toBeVisible();
    //   });
    
    });