import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  blurAlphaMask,
  computeMaskBoundsFromAlpha,
  countMaskedPixels,
  cropAlphaBuffer,
  dilateAlphaMask,
  expandMaskBounds,
  intersectAlphaMasks,
  planMaskedCrop,
  planWholeCanvasCrop,
  subtractAlphaMasks,
  unionAlphaMasks,
} from "../../src/lib/utils/inpaintCrop.ts";

function makeMask(width: number, height: number, rect?: { x: number; y: number; w: number; h: number }): Uint8Array {
  const buf = new Uint8Array(width * height);
  if (!rect) return buf;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (x >= 0 && x < width && y >= 0 && y < height) {
        buf[y * width + x] = 255;
      }
    }
  }
  return buf;
}

describe("inpaintCrop helpers", () => {
  it("computes tight bounding box and returns null for empty masks", () => {
    const empty = makeMask(64, 64);
    assert.equal(computeMaskBoundsFromAlpha(empty, 64, 64), null);

    const rectMask = makeMask(100, 80, { x: 12, y: 20, w: 30, h: 15 });
    const bounds = computeMaskBoundsFromAlpha(rectMask, 100, 80);
    assert.deepEqual(bounds, {
      minX: 12,
      minY: 20,
      maxX: 41,
      maxY: 34,
      pixelCount: 450,
    });
  });

  it("dilates and blurs alpha masks cleanly", () => {
    const mask = makeMask(40, 40, { x: 14, y: 14, w: 12, h: 12 });
    const dilated = dilateAlphaMask(mask, 40, 40, 2);
    const bounds = computeMaskBoundsFromAlpha(dilated, 40, 40)!;
    assert.equal(bounds.minX, 12);
    assert.equal(bounds.maxX, 27);
    assert.equal(bounds.minY, 12);
    assert.equal(bounds.maxY, 27);

    const blurred = blurAlphaMask(dilated, 40, 40, 4);
    // Center stays solid, outer edge softens between 0 and 255
    assert.ok(blurred[20 * 40 + 20] > 230);
    assert.ok(blurred[11 * 40 + 20] > 0 && blurred[11 * 40 + 20] < 255);
  });

  it("plans Neo-Forge Only Masked crop with padding, clamping, min size, and 16px alignment", () => {
    // Small mask near top-left corner on a 1920x1080 canvas
    const smallCorner = makeMask(1920, 1080, { x: 10, y: 12, w: 40, h: 30 });
    const bounds = computeMaskBoundsFromAlpha(smallCorner, 1920, 1080)!;
    const plan = planMaskedCrop(bounds, 1920, 1080, {
      padding: 32,
      targetSize: 1024,
      align: 16,
      minCropSize: 64,
    });

    assert.equal(plan.isCropped, true);
    assert.equal(plan.cropX, 0); // clamped at left edge
    assert.equal(plan.cropY, 0); // clamped at top edge
    assert.equal(plan.cropW, 10 + 40 + 32); // 82
    assert.equal(plan.cropH, 12 + 30 + 32); // 74
    assert.equal(plan.targetW % 16, 0);
    assert.equal(plan.targetH % 16, 0);
    assert.equal(plan.targetW, 1024); // longest side scaled to targetSize
    assert.ok(plan.targetH >= 896 && plan.targetH <= 960);

    // Whole canvas plan is never marked cropped
    const whole = planWholeCanvasCrop(1024, 768);
    assert.equal(whole.isCropped, false);
    assert.equal(whole.cropW, 1024);
    assert.equal(whole.cropH, 768);
  });

  it("performs boolean set operations and crops alpha buffers", () => {
    const a = makeMask(40, 40, { x: 5, y: 5, w: 20, h: 20 });
    const b = makeMask(40, 40, { x: 15, y: 15, w: 20, h: 20 });

    const inter = intersectAlphaMasks(a, b);
    assert.equal(countMaskedPixels(inter), 10 * 10);

    const diff = subtractAlphaMasks(a, b);
    assert.equal(countMaskedPixels(diff), 20 * 20 - 10 * 10);

    const uni = unionAlphaMasks([a, b], 40 * 40);
    assert.equal(countMaskedPixels(uni), 20 * 20 * 2 - 10 * 10);

    const cropped = cropAlphaBuffer(a, 40, 5, 5, 20, 20);
    assert.equal(cropped.length, 400);
    assert.equal(countMaskedPixels(cropped), 400);
  });

  it("matches brute-force dilation across soft values, borders, and empty masks", () => {
    const bruteDilate = (src: Uint8Array, w: number, h: number, r: number): Uint8Array => {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let m = 0;
          for (let dy = -r; dy <= r; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= h) continue;
            for (let dx = -r; dx <= r; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= w) continue;
              const v = src[ny * w + nx];
              if (v > m) m = v;
            }
          }
          out[y * w + x] = m;
        }
      }
      return out;
    };

    const empty = new Uint8Array(32 * 24);
    assert.deepEqual(dilateAlphaMask(empty, 32, 24, 5), empty);
    assert.deepEqual(blurAlphaMask(empty, 32, 24, 5), empty);

    const w = 48;
    const h = 36;
    const soft = new Uint8Array(w * h);
    // Corner pixel + interior soft patch + bottom-right edge pixel
    soft[0] = 180;
    soft[10 * w + 12] = 95;
    soft[11 * w + 13] = 240;
    soft[12 * w + 14] = 130;
    soft[(h - 1) * w + (w - 1)] = 210;

    for (const r of [1, 3, 6]) {
      assert.deepEqual(dilateAlphaMask(soft, w, h, r), bruteDilate(soft, w, h, r));
    }

    const blurred = blurAlphaMask(soft, w, h, 4);
    assert.ok(blurred[0] > 0);
    assert.ok(blurred[11 * w + 13] > blurred[11 * w + 18]);
    assert.ok(blurred[(h - 1) * w + (w - 1)] > 0);
  });

  it("expands mask bounds identically to dilation bounds without scanning pixels", () => {
    const mask = makeMask(120, 90, { x: 2, y: 80, w: 10, h: 8 });
    const raw = computeMaskBoundsFromAlpha(mask, 120, 90)!;
    const expanded = expandMaskBounds(raw, 6, 120, 90);
    const dilatedBounds = computeMaskBoundsFromAlpha(dilateAlphaMask(mask, 120, 90, 6), 120, 90)!;
    assert.equal(expanded.minX, dilatedBounds.minX);
    assert.equal(expanded.minY, dilatedBounds.minY);
    assert.equal(expanded.maxX, dilatedBounds.maxX);
    assert.equal(expanded.maxY, dilatedBounds.maxY);
  });

  it("handles ROI-bounded dilation and blur quickly on a large canvas", () => {
    const w = 1760;
    const h = 2368;
    const mask = makeMask(w, h, { x: 700, y: 800, w: 220, h: 280 });
    const t0 = performance.now();
    const dilated = dilateAlphaMask(mask, w, h, 16);
    const blurred = blurAlphaMask(dilated, w, h, 12);
    const elapsedMs = performance.now() - t0;

    const bounds = computeMaskBoundsFromAlpha(dilated, w, h)!;
    assert.equal(bounds.minX, 684);
    assert.equal(bounds.maxX, 935);
    assert.equal(bounds.minY, 784);
    assert.equal(bounds.maxY, 1095);
    assert.ok(blurred[900 * w + 800] > 230);
    assert.ok(elapsedMs < 2000, `Expected fast ROI ops on 1760x2368, took ${elapsedMs.toFixed(1)}ms`);
  });
});
