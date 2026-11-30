/**
 * File baru ini bertugas melacak file .spec.ts (atau Page Object) yang memanggil healPage, mencari selector lama yang rusak, menggantinya 
 * langsung dengan selector baru dari AI, dan membuat file healing-changes.diff.
 */

/**
 * HEAL_MODE=suggest (Default): Menyimpan daftar saran perbaikan ke healing-suggestions.json 
 * beserta pratinjau baris lama vs baris baru tanpa menyentuh file .spec.ts.

HEAL_MODE=apply (atau dipanggil via approve-heal.ts): 
Langsung menimpa baris kode di .spec.ts dan menghasilkan healing-changes.diff.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';

const SUGGESTION_FILE = path.join(process.cwd(), 'healing-suggestions.json');

export interface CallerLocation {
    filePath: string;
    lineNumber: number;
}

export interface HealingSuggestion {
    filePath: string;
    relativeFile: string;
    lineNumber: number;
    oldSelector: string;
    newLocatorRaw: string;
    cleanReplacement: string;
    confidence: number;
    reason: string;
    originalLinePreview: string;
    suggestedLinePreview: string;
    timestamp: string;
}

// 1. Melacak lokasi file & nomor baris pemanggil dari Stack Trace
export function captureCallerLocation(): CallerLocation | null {
    const stack = new Error().stack;
    if (!stack) return null;

    const lines = stack.split('\n');
    for (const line of lines) {
        if (
            (line.includes('.spec.ts') || line.includes('.test.ts') || line.includes('pages')) &&
            !line.includes('node_modules')
        ) {
            const match = line.match(/\(?([a-zA-Z]:\\[^:]+|\/[^:]+):(\d+):\d+\)?/);
            if (match) {
                return {
                    filePath: match[1],
                    lineNumber: parseInt(match[2], 10),
                };
            }
        }
    }
    return null;
}

// Helper: Membersihkan wrapper "page.locator('...')" agar rapi saat disisipkan ke healPage
function normalizeReplacement(newLocatorCode: string): string {
    const trimmed = newLocatorCode.trim();
    const simpleLocatorMatch = trimmed.match(/^page\.locator\(['"`](.+?)['"`]\)$/);
    return simpleLocatorMatch ? simpleLocatorMatch[1] : trimmed;
}

// Helper: Menghasilkan baris kode baru hasil substitusi string selector
function buildUpdatedLine(originalLine: string, oldSelector: string, replacementValue: string): string | null {
    const singleQuotedOld = `'${oldSelector}'`;
    const doubleQuotedOld = `"${oldSelector}"`;
    const backtickOld = `\`${oldSelector}\``;

    if (originalLine.includes(singleQuotedOld)) {
        return originalLine.replace(singleQuotedOld, `'${replacementValue}'`);
    }
    if (originalLine.includes(doubleQuotedOld)) {
        return originalLine.replace(doubleQuotedOld, `"${replacementValue}"`);
    }
    if (originalLine.includes(backtickOld)) {
        return originalLine.replace(backtickOld, `\`${replacementValue}\``);
    }
    return null;
}

// 2. Entry Point dari Fixture: Pilih mode 'suggest' atau 'apply'
export function handleAutoPatch(
    caller: CallerLocation | null,
    oldSelector: string,
    newLocatorCode: string,
    confidence: number,
    reason: string
): boolean {
    if (!caller || !fs.existsSync(caller.filePath)) {
        console.warn('⚠️ [Auto-Patcher] Lokasi file pemanggil tidak ditemukan.');
        return false;
    }

    const fileContent = fs.readFileSync(caller.filePath, 'utf-8');
    const lines = fileContent.split(/\r?\n/);
    const targetIndex = caller.lineNumber - 1;

    if (targetIndex < 0 || targetIndex >= lines.length) return false;

    const originalLine = lines[targetIndex];
    const cleanReplacement = normalizeReplacement(newLocatorCode);
    const updatedLine = buildUpdatedLine(originalLine, oldSelector, cleanReplacement);

    if (!updatedLine) {
        console.warn(`⚠️ [Auto-Patcher] String "${oldSelector}" tidak ditemukan pada baris ${caller.lineNumber}.`);
        return false;
    }

    const suggestion: HealingSuggestion = {
        filePath: caller.filePath,
        relativeFile: path.relative(process.cwd(), caller.filePath),
        lineNumber: caller.lineNumber,
        oldSelector,
        newLocatorRaw: newLocatorCode,
        cleanReplacement,
        confidence,
        reason,
        originalLinePreview: originalLine.trim(),
        suggestedLinePreview: updatedLine.trim(),
        timestamp: new Date().toISOString(),
    };

    const mode = (process.env.HEAL_MODE || 'suggest').toLowerCase();

    // Jika mode = apply, langsung tulis ulang file sumber
    if (mode === 'apply') {
        const applied = applySingleSuggestion(suggestion);
        if (applied) generateGitDiff([caller.filePath]);
        return applied;
    }

    // Jika mode = suggest (default), simpan ke healing-suggestions.json untuk ditinjau
    saveSuggestionToQueue(suggestion);
    return true;
}

// 3. Menyimpan saran ke antrean JSON (Mode Suggest)
function saveSuggestionToQueue(suggestion: HealingSuggestion) {
    let queue: HealingSuggestion[] = [];
    if (fs.existsSync(SUGGESTION_FILE)) {
        try {
            queue = JSON.parse(fs.readFileSync(SUGGESTION_FILE, 'utf-8'));
        } catch {
            queue = [];
        }
    }

    // Update jika file & baris yang sama sudah ada, atau tambahkan baru
    const existingIdx = queue.findIndex(
        (item) => item.filePath === suggestion.filePath && item.lineNumber === suggestion.lineNumber
    );

    if (existingIdx >= 0) {
        queue[existingIdx] = suggestion;
    } else {
        queue.push(suggestion);
    }

    fs.writeFileSync(SUGGESTION_FILE, JSON.stringify(queue, null, 2), 'utf-8');
    console.log(
        `💡 [Suggest Mode] Saran perubahan dicatat di healing-suggestions.json -> ${suggestion.relativeFile}:${suggestion.lineNumber}`
    );
    console.log(`   - Lama : ${suggestion.originalLinePreview}`);
    console.log(`   + Saran: ${suggestion.suggestedLinePreview}`);
}

// 4. Menerapkan satu saran perubahan ke file sumber
function applySingleSuggestion(item: HealingSuggestion): boolean {
    if (!fs.existsSync(item.filePath)) {
        console.warn(`⚠️ File tidak ditemukan: ${item.filePath}`);
        return false;
    }

    const fileContent = fs.readFileSync(item.filePath, 'utf-8');
    const lines = fileContent.split(/\r?\n/);
    const targetIndex = item.lineNumber - 1;

    if (targetIndex < 0 || targetIndex >= lines.length) return false;

    const updatedLine = buildUpdatedLine(lines[targetIndex], item.oldSelector, item.cleanReplacement);
    if (!updatedLine) {
        console.warn(
            `⚠️ Lewati ${item.relativeFile}:${item.lineNumber} (selector "${item.oldSelector}" sudah berubah atau tidak cocok).`
        );
        return false;
    }

    lines[targetIndex] = updatedLine;
    fs.writeFileSync(item.filePath, lines.join('\n'), 'utf-8');

    console.log(`🛠️ [Applied] ${item.relativeFile} (Baris ${item.lineNumber}) diperbarui:`);
    console.log(`   - Lama: ${item.originalLinePreview}`);
    console.log(`   + Baru: ${updatedLine.trim()}`);
    return true;
}

// 5. Membuat file git diff untuk review developer
function generateGitDiff(filePaths: string[]) {
    try {
        const uniqueFiles = Array.from(new Set(filePaths)).map((f) => `"${f}"`).join(' ');
        const diffOutput = execSync(`git diff ${uniqueFiles}`, { encoding: 'utf-8' });
        if (diffOutput) {
            fs.writeFileSync(path.join(process.cwd(), 'healing-changes.diff'), diffOutput, 'utf-8');
            console.log(`📄 [Git Diff] Perubahan disimpan ke healing-changes.diff.`);
        }
    } catch {
        // Abaikan jika folder belum di-init dengan git
    }
}

// 6. Dipanggil oleh CLI (src/approve-heal.ts) untuk menerapkan semua antrean saran
export function applyAllQueuedSuggestions() {
    if (!fs.existsSync(SUGGESTION_FILE)) {
        console.log('ℹ️ Tidak ada file healing-suggestions.json. Jalankan tes terlebih dahulu.');
        return;
    }

    const queue: HealingSuggestion[] = JSON.parse(fs.readFileSync(SUGGESTION_FILE, 'utf-8'));
    if (queue.length === 0) {
        console.log('ℹ️ Antrean saran kosong. Tidak ada perubahan yang perlu diterapkan.');
        return;
    }

    console.log(`🚀 Menerapkan ${queue.length} saran self-healing ke kode sumber...\n`);
    const modifiedFiles: string[] = [];

    for (const item of queue) {
        const ok = applySingleSuggestion(item);
        if (ok) modifiedFiles.push(item.filePath);
    }

    if (modifiedFiles.length > 0) {
        generateGitDiff(modifiedFiles);
    }

    // Kosongkan antrean setelah selesai diterapkan
    fs.writeFileSync(SUGGESTION_FILE, '[]', 'utf-8');
    console.log('\n✅ Selesai! Semua saran yang valid telah ditulis ke file pengujian Anda.');
}

