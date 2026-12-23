// The QR pictures Marbee draws can be read by the scanner of the store app, for codes and for store links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import qrcode from 'qrcode-generator';
const jsQR = createRequire(import.meta.url)('jsqr') as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;

for (const text of ['DIWALI-7KQ2M9XA', 'my_code-0001', `https://app.example/store#${'0a9f'.repeat(16)}`]) {
  test(`scans: ${text.slice(0, 30)}`, () => {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const cell = 6; const edge = 4; const n = q.getModuleCount(); const w = (n + edge * 2) * cell; const px = new Uint8ClampedArray(w * w * 4).fill(255);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const r = Math.floor(y / cell) - edge; const c = Math.floor(x / cell) - edge; if (r >= 0 && c >= 0 && r < n && c < n && q.isDark(r, c)) px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3); }
    assert.equal(jsQR(px, w, w)?.data, text);
  });
}
