import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  planCanvasInpaintSteps,
  type MaskStepInput,
  type RegionStepInput,
} from "../../src/lib/utils/canvasInpaintPlan.ts";

function makeMaskRect(
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
): Uint8Array {
  const buf = new Uint8Array(w * h);
  for (let py = y; py < y + rh; py++) {
    for (let px = x; px < x + rw; px++) {
      if (px >= 0 && px < w && py >= 0 && py < h) {
        buf[py * w + px] = 255;
      }
    }
  }
  return buf;
}

function baseMask(overrides: Partial<MaskStepInput> & { id: string; name: string; alpha: Uint8Array }): MaskStepInput {
  return {
    enabled: true,
    prompt: "",
    negativePrompt: "",
    useCustomDenoise: false,
    denoise: 0.75,
    growMaskBy: 6,
    maskBlur: 8,
    inpaintArea: "whole",
    onlyMaskedPadding: 32,
    cropTargetSize: 1024,
    preserveUnmasked: true,
    ...overrides,
  };
}

function baseRegion(overrides: Partial<RegionStepInput> & { id: string; name: string; alpha: Uint8Array; prompt: string }): RegionStepInput {
  return {
    enabled: true,
    negativePrompt: "",
    strength: 1.0,
    useCustomDenoise: false,
    denoise: 0.75,
    maskBlur: 8,
    inpaintArea: "only_masked",
    onlyMaskedPadding: 32,
    cropTargetSize: 1024,
    ...overrides,
  };
}

describe("canvasInpaintChain planner", () => {
  it("runs a single mask step with merged prompt and mask settings", () => {
    const steps = planCanvasInpaintSteps({
      width: 64,
      height: 64,
      globalPrompt: "masterpiece, forest",
      globalNegativePrompt: "blurry",
      globalDenoise: 0.8,
      globalGrowMaskBy: 6,
      masks: [
        baseMask({
          id: "m1",
          name: "Face Mask",
          alpha: makeMaskRect(64, 64, 8, 8, 16, 16),
          prompt: "blue eyes",
          useCustomDenoise: true,
          denoise: 0.55,
          inpaintArea: "only_masked",
          onlyMaskedPadding: 48,
          cropTargetSize: 768,
        }),
      ],
      regions: [],
    });

    assert.equal(steps.length, 1);
    assert.equal(steps[0].positivePrompt, "masterpiece, forest, blue eyes");
    assert.equal(steps[0].denoise, 0.55);
    assert.equal(steps[0].inpaintArea, "only_masked");
    assert.equal(steps[0].onlyMaskedPadding, 48);
    assert.equal(steps[0].cropTargetSize, 768);
  });

  it("splits overlapping mask + regions into base remainder and per-region intersections, plus disjoint regions", () => {
    const w = 100;
    const h = 100;
    // Mask covers x=10..59, y=10..59 (2500 px)
    const m1 = makeMaskRect(w, h, 10, 10, 50, 50);
    // Region 1 overlaps left half of m1: x=10..29, y=10..59 (1000 px)
    const r1 = makeMaskRect(w, h, 10, 10, 20, 50);
    // Region 2 does NOT overlap m1: x=70..89, y=70..89 (400 px)
    const r2 = makeMaskRect(w, h, 70, 70, 20, 20);

    const steps = planCanvasInpaintSteps({
      width: w,
      height: h,
      globalPrompt: "1girl",
      globalNegativePrompt: "lowres",
      globalDenoise: 0.75,
      globalGrowMaskBy: 6,
      masks: [
        baseMask({
          id: "m1",
          name: "Main Mask",
          alpha: m1,
          prompt: "detailed outfit",
        }),
      ],
      regions: [
        baseRegion({
          id: "r1",
          name: "Red Sleeve",
          alpha: r1,
          prompt: "red sleeve",
          useCustomDenoise: true,
          denoise: 0.62,
        }),
        baseRegion({
          id: "r2",
          name: "Hat",
          alpha: r2,
          prompt: "witch hat",
          useCustomDenoise: true,
          denoise: 0.85,
        }),
      ],
    });

    assert.equal(steps.length, 3);
    // Step 0: uncovered remainder of Main Mask
    assert.equal(steps[0].label, "Main Mask (base)");
    assert.equal(steps[0].positivePrompt, "1girl, detailed outfit");
    assert.equal(steps[0].denoise, 0.75);
    // Step 1: intersection Main Mask ∩ Red Sleeve
    assert.equal(steps[1].label, "Main Mask ∩ Red Sleeve");
    assert.equal(steps[1].positivePrompt, "1girl, detailed outfit, red sleeve");
    assert.equal(steps[1].denoise, 0.62);
    // Step 2: standalone disjoint region Hat
    assert.equal(steps[2].label, "Hat");
    assert.equal(steps[2].positivePrompt, "1girl, witch hat");
    assert.equal(steps[2].denoise, 0.85);
  });

  it("skips empty remainder when regions completely cover a mask, and ignores disabled/empty layers", () => {
    const w = 64;
    const h = 64;
    const m1 = makeMaskRect(w, h, 10, 10, 20, 20);
    const r1 = makeMaskRect(w, h, 8, 8, 24, 24);
    const disabledRegion = makeMaskRect(w, h, 40, 40, 16, 16);

    const steps = planCanvasInpaintSteps({
      width: w,
      height: h,
      globalPrompt: "scene",
      globalNegativePrompt: "",
      globalDenoise: 0.7,
      globalGrowMaskBy: 4,
      masks: [baseMask({ id: "m1", name: "M1", alpha: m1 })],
      regions: [
        baseRegion({ id: "r1", name: "Full Cover", alpha: r1, prompt: "gold armor" }),
        baseRegion({ id: "r2", name: "Disabled", alpha: disabledRegion, prompt: "ignored", enabled: false }),
        baseRegion({ id: "r3", name: "No Prompt", alpha: disabledRegion, prompt: "   " }),
      ],
    });

    assert.equal(steps.length, 1);
    assert.equal(steps[0].label, "M1 ∩ Full Cover");
    assert.equal(steps[0].positivePrompt, "scene, gold armor");
  });
});
