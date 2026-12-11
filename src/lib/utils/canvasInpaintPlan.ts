import {
  countMaskedPixels,
  intersectAlphaMasks,
  subtractAlphaMasks,
  unionAlphaMasks,
  type InpaintAreaMode,
} from "./inpaintCrop.js";
import { mergeRegionalPromptText } from "./promptSchedule.js";
import { regionStrengthToDenoise } from "./regionalMask.js";

const MIN_STEP_MASK_PIXELS = 16;

export interface MaskStepInput {
  id: string;
  name: string;
  alpha: Uint8Array;
  enabled: boolean;
  prompt: string;
  negativePrompt: string;
  useCustomDenoise: boolean;
  denoise: number;
  growMaskBy: number;
  maskBlur: number;
  inpaintArea: InpaintAreaMode;
  onlyMaskedPadding: number;
  cropTargetSize: number;
  preserveUnmasked: boolean;
}

export interface RegionStepInput {
  id: string;
  name: string;
  alpha: Uint8Array;
  enabled: boolean;
  prompt: string;
  negativePrompt: string;
  strength: number;
  useCustomDenoise: boolean;
  denoise: number;
  maskBlur: number;
  inpaintArea: InpaintAreaMode;
  onlyMaskedPadding: number;
  cropTargetSize: number;
}

export interface PlannedInpaintStep {
  label: string;
  alpha: Uint8Array;
  positivePrompt: string;
  negativePrompt: string;
  denoise: number;
  growMaskBy: number;
  maskBlur: number;
  inpaintArea: InpaintAreaMode;
  onlyMaskedPadding: number;
  cropTargetSize: number;
  preserveUnmasked: boolean;
  sourceLayerIds: string[];
}

export interface PlanCanvasInpaintInput {
  width: number;
  height: number;
  globalPrompt: string;
  globalNegativePrompt: string;
  globalDenoise: number;
  globalGrowMaskBy: number;
  masks: MaskStepInput[];
  regions: RegionStepInput[];
}

function clampDenoise(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0.01, Math.min(1, value));
}

function resolveMaskStepPrompt(globalPrompt: string, maskPrompt: string): string {
  const trimmed = maskPrompt.trim();
  if (!trimmed) return globalPrompt;
  return mergeRegionalPromptText(globalPrompt, trimmed);
}

/**
 * Pure planner for multi-mask and regional-prompt inpaint chains.
 *
 * Rules:
 * - Each enabled mask with painted pixels is processed in order.
 * - Any enabled region (with painted area + non-empty prompt) that overlaps a
 *   mask is applied specifically to `mask ∩ region` using the merged mask+region
 *   prompt and region settings; the uncovered `mask \ ⋃(overlapping regions)`
 *   runs first (if >= 16 px) with the mask's own prompt/settings.
 * - Any enabled region with painted area + prompt that did NOT intersect any
 *   active mask runs as its own inpaint step with the region's prompt/settings.
 */
export function planCanvasInpaintSteps(
  input: PlanCanvasInpaintInput,
): PlannedInpaintStep[] {
  const pixelLen = Math.max(0, Math.round(input.width) * Math.round(input.height));
  if (pixelLen === 0) return [];

  const activeMasks = input.masks.filter(
    (m) => m.enabled && countMaskedPixels(m.alpha) >= MIN_STEP_MASK_PIXELS,
  );
  const activeRegions = input.regions.filter(
    (r) =>
      r.enabled &&
      r.prompt.trim().length > 0 &&
      countMaskedPixels(r.alpha) >= MIN_STEP_MASK_PIXELS,
  );

  const steps: PlannedInpaintStep[] = [];
  const consumedRegionIds = new Set<string>();

  for (const mask of activeMasks) {
    const maskPrompt = resolveMaskStepPrompt(input.globalPrompt, mask.prompt);
    const maskNegative = mask.negativePrompt.trim() || input.globalNegativePrompt;
    const maskDenoise = clampDenoise(
      mask.useCustomDenoise ? mask.denoise : input.globalDenoise,
      input.globalDenoise,
    );

    const intersections: Array<{ region: RegionStepInput; alpha: Uint8Array }> = [];
    for (const region of activeRegions) {
      const inter = intersectAlphaMasks(mask.alpha, region.alpha);
      if (countMaskedPixels(inter) >= MIN_STEP_MASK_PIXELS) {
        intersections.push({ region, alpha: inter });
      }
    }

    if (intersections.length === 0) {
      steps.push({
        label: mask.name,
        alpha: new Uint8Array(mask.alpha),
        positivePrompt: maskPrompt,
        negativePrompt: maskNegative,
        denoise: maskDenoise,
        growMaskBy: Math.max(0, Math.round(mask.growMaskBy)),
        maskBlur: Math.max(0, Math.round(mask.maskBlur)),
        inpaintArea: mask.inpaintArea,
        onlyMaskedPadding: Math.max(0, Math.round(mask.onlyMaskedPadding)),
        cropTargetSize: Math.max(64, Math.round(mask.cropTargetSize)),
        preserveUnmasked: mask.preserveUnmasked,
        sourceLayerIds: [mask.id],
      });
      continue;
    }

    const regionUnion = unionAlphaMasks(
      intersections.map((item) => item.alpha),
      pixelLen,
    );
    const remainder = subtractAlphaMasks(mask.alpha, regionUnion);
    if (countMaskedPixels(remainder) >= MIN_STEP_MASK_PIXELS) {
      steps.push({
        label: `${mask.name} (base)`,
        alpha: remainder,
        positivePrompt: maskPrompt,
        negativePrompt: maskNegative,
        denoise: maskDenoise,
        growMaskBy: Math.max(0, Math.round(mask.growMaskBy)),
        maskBlur: Math.max(0, Math.round(mask.maskBlur)),
        inpaintArea: mask.inpaintArea,
        onlyMaskedPadding: Math.max(0, Math.round(mask.onlyMaskedPadding)),
        cropTargetSize: Math.max(64, Math.round(mask.cropTargetSize)),
        preserveUnmasked: mask.preserveUnmasked,
        sourceLayerIds: [mask.id],
      });
    }

    for (const { region, alpha } of intersections) {
      consumedRegionIds.add(region.id);
      const regionDenoise = region.useCustomDenoise
        ? clampDenoise(region.denoise, maskDenoise)
        : mask.useCustomDenoise
          ? maskDenoise
          : regionStrengthToDenoise(region.strength);
      const useRegionCrop = region.inpaintArea === "only_masked";
      steps.push({
        label: `${mask.name} ∩ ${region.name}`,
        alpha,
        positivePrompt: mergeRegionalPromptText(maskPrompt, region.prompt),
        negativePrompt: region.negativePrompt.trim() || maskNegative,
        denoise: regionDenoise,
        growMaskBy: Math.max(0, Math.round(mask.growMaskBy)),
        maskBlur: Math.max(0, Math.round(Math.max(mask.maskBlur, region.maskBlur))),
        inpaintArea:
          useRegionCrop || mask.inpaintArea === "only_masked" ? "only_masked" : "whole",
        onlyMaskedPadding: Math.max(
          0,
          Math.round(useRegionCrop ? region.onlyMaskedPadding : mask.onlyMaskedPadding),
        ),
        cropTargetSize: Math.max(
          64,
          Math.round(useRegionCrop ? region.cropTargetSize : mask.cropTargetSize),
        ),
        preserveUnmasked: mask.preserveUnmasked,
        sourceLayerIds: [mask.id, region.id],
      });
    }
  }

  for (const region of activeRegions) {
    if (consumedRegionIds.has(region.id)) continue;
    steps.push({
      label: region.name,
      alpha: new Uint8Array(region.alpha),
      positivePrompt: mergeRegionalPromptText(input.globalPrompt, region.prompt),
      negativePrompt: region.negativePrompt.trim() || input.globalNegativePrompt,
      denoise: region.useCustomDenoise
        ? clampDenoise(region.denoise, input.globalDenoise)
        : regionStrengthToDenoise(region.strength),
      growMaskBy: Math.max(0, Math.round(input.globalGrowMaskBy)),
      maskBlur: Math.max(0, Math.round(region.maskBlur)),
      inpaintArea: region.inpaintArea,
      onlyMaskedPadding: Math.max(0, Math.round(region.onlyMaskedPadding)),
      cropTargetSize: Math.max(64, Math.round(region.cropTargetSize)),
      preserveUnmasked: true,
      sourceLayerIds: [region.id],
    });
  }

  return steps;
}
