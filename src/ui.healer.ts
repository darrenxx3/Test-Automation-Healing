/**
 * bertugas mengambil elemen interaktif di layar, 
 * mengirimkannya ke Ollama lokal, memvalidasi tingkat keyakinan (confidence score), 
 * menyimpan cache, dan mencatat hasil pemulihan ke healing-report.log agar developer tahu locator mana yang harus diperbarui di kode asli.
 */
import { Page } from '@playwright/test';
import OpenAI from 'openai';
import * as fs from 'fs';
import * as path from 'path';

// Menghubungkan ke Ollama Lokal (Gratis tanpa API Key asli)
const ollama = new OpenAI({
  baseURL: 'http://localhost:11434/v1',
  apiKey: 'ollama',
});

const MODEL_NAME = 'qwen2.5-coder:3b'; // Bisa diganti 'llama3' atau 'llama3.2'
const CACHE_FILE = path.join(process.cwd(), 'healing-cache.json');
const REPORT_FILE = path.join(process.cwd(), 'healing-report.log');

interface HealResult {
  success: boolean;
  newLocator: string | null;
  confidence: number;
  reason: string;
}

// 1. Ambil hanya elemen interaktif agar proses LLM lokal cepat & ringan
export async function extractDomSnapshot(page: Page): Promise<string> {
  if (page.isClosed()) {
    throw new Error('[self-heal] Browser/Page sudah tertutup.');
  }

  return await page.evaluate(() => {
    const selectors = [
      'button', 'a', 'input', 'select',
      'textarea', '[role]', '[data-testid]', 'label'
    ];
    const nodes = document.querySelectorAll(selectors.join(','));

    return Array.from(nodes)
      .slice(0, 150) // Batasi maks 150 elemen
      .map((el) => {
        const attrs: string[] = [];
        ['id', 'class', 'name', 'type', 'role', 'aria-label', 'data-testid', 'placeholder'].forEach((attr) => {
          const val = el.getAttribute(attr);
          if (val) attrs.push(`${attr}="${val.slice(0, 60)}"`);
        });
        const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
        return `<${el.tagName.toLowerCase()} ${attrs.join(' ')}>${text}</${el.tagName.toLowerCase()}>`;
      })
      .join('\n');
  });
}

// 2. Fungsi Utama Penyembuh Locator
export async function healLocator(
  page: Page,
  brokenSelector: string,
  actionType: string,
  errorMessage: string
): Promise<HealResult> {
  // Cek Cache terlebih dahulu agar tidak memanggil LLM berulang kali
  const cache = fs.existsSync(CACHE_FILE)
    ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))
    : {};

  if (cache[brokenSelector]) {
    console.log(`⚡ [Cache Hit] Menggunakan locator tersimpan: ${brokenSelector} -> ${cache[brokenSelector].newLocator}`);
    return {
      success: true,
      newLocator: cache[brokenSelector].newLocator,
      confidence: cache[brokenSelector].confidence,
      reason: 'Loaded from local cache',
    };
  }

  console.log(`🔍 [Self-Healing] Menganalisis DOM dengan Ollama untuk: "${brokenSelector}" (Action: ${actionType})...`);
  const domSnapshot = await extractDomSnapshot(page);

  // Penting: Gunakan placeholder netral di contoh JSON agar model kecil (3B) tidak menyalin mentah-mentah
  const prompt = `You are a Playwright TypeScript automation expert. A UI locator failed to match any element.
BROKEN LOCATOR: ${brokenSelector}
INTENDED ACTION: ${actionType} (if 'fill', target must be an input/textarea; if 'click', target is usually a button/link/checkbox)
ERROR: ${errorMessage}

CURRENT DOM INTERACTIVE ELEMENTS:
${domSnapshot}

Analyze the semantic meaning of the BROKEN LOCATOR and match it with the most appropriate element in CURRENT DOM INTERACTIVE ELEMENTS.
Return ONE valid Playwright locator string using this priority:
1. page.getByRole('...', { name: '...' })
2. page.getByTestId('...')
3. page.getByLabel('...')
4. page.getByPlaceholder('...')
5. page.locator('css_selector')

Respond ONLY with a valid JSON object using this schema (replace values with your actual findings):
{
  "locator": "page.locator('<actual_css_or_playwright_locator>')",
  "confidence": 0.90,
  "reason": "<short explanation of why this element matches>"
}`;

  try {
    const response = await ollama.chat.completions.create({
      model: MODEL_NAME,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1, // Deterministik
      response_format: { type: 'json_object' },
    });

    const rawContent = response.choices[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(rawContent);

    const confidence = Number(parsed.confidence ?? 0);
    const newLocator = String(parsed.locator ?? '');
    const reason = String(parsed.reason ?? '');

    // Confidence Gate: Tolak jika AI ragu-ragu (< 0.75) agar tidak salah klik elemen
    if (!newLocator || confidence < 0.75) {
      console.warn(`⚠️ [Self-Healing Gagal] Confidence terlalu rendah (${confidence}).`);
      return { success: false, newLocator: null, confidence, reason };
    }

    // Simpan ke Cache
    cache[brokenSelector] = { newLocator, confidence, updatedAt: new Date().toISOString() };
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));

    // Catat ke Log Laporan Developer untuk Maintenance Code
    const logEntry = `[${new Date().toISOString()}] BROKEN: "${brokenSelector}" ---> HEALED TO: "${newLocator}" | Confidence: ${confidence} | Reason: ${reason}\n`;
    fs.appendFileSync(REPORT_FILE, logEntry);
    console.log(`✅ [Self-Healing Berhasil] ${logEntry.trim()}`);

    return { success: true, newLocator, confidence, reason };
  } catch (err) {
    console.error('❌ Gagal menghubungi Ollama lokal:', err);
    return { success: false, newLocator: null, confidence: 0, reason: 'LLM Error' };
  }
}
