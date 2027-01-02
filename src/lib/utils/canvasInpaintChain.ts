import type { ControlNetPayload, GenerationParams } from "../types/index.js";
import { uploadImageBytes } from "./api.js";
import {
  alphaToAlphaMaskCanvas,
  canvasToFastPreviewBlob,
  canvasToPngBlob,
  loadImageFromBytes,
  prepareInpaintStepBuffers,
  releaseCanvas,
  stitchInpaintOutput,
  yieldToMainThread,
} from "./inpaintCrop.js";
import {
  planCanvasInpaintSteps,
  type MaskStepInput,
  type PlanCanvasInpaintInput,
  type PlannedInpaintStep,
  type RegionStepInput,
} from "./canvasInpaintPlan.js";
import {
  markCanvasManagedPrompt,
  unmarkCanvasManagedPrompt,
} from "./inpaintResultBridge.js";
import { MAX_CONTROLNET_SLOTS } from "./controlnetSlots.js";
import { regionalChainStepSeed } from "./regionalChainSeed.js";
import { suppressRegionalChainGallerySave } from "./regionalChainGallery.js";
import {
  tempOutputToUploadBytes,
  waitForPromptCompletion,
  waitForPromptOutput,
} from "./waitForPrompt.js";

export {
  planCanvasInpaintSteps,
  type MaskStepInput,
  type PlanCanvasInpaintInput,
  type PlannedInpaintStep,
  type RegionStepInput,
};

export interface ActiveControlNetLayerInput {
  layerId: string;
  preset: string | null;
  controlnetModel: string;
  preprocessor: string | null;
  strength: number;
  startPercent: number;
  endPercent: number;
  canvas: HTMLCanvasElement;
}

export interface CanvasInpaintChainCallbacks {
  submit: (
    params: GenerationParams,
    ctx: { index: number; total: number; label: string; isFinalOutput: boolean },
  ) => Promise<{ promptId: string; seed: string }>;
  onStep?: (info: { index: number; total: number; label: string }) => void;
  onWaitingForOutput?: () => void;
  shouldCancel?: () => boolean;
}

export interface CanvasInpaintChainOutput {
  lastPromptId: string;
  seed: string;
  stepCount: number;
  fullPreviewUrl: string;
  patchPreviewUrl: string;
  width: number;
  height: number;
  label: string;
  sourceLayerIds: string[];
}

/**
 * Execute one or more planned canvas inpaint steps sequentially, with
 * Neo-Forge/A1111 crop-resize-inpaint-stitch-back per step, returning a full
 * stitched preview + isolated transparent-background change patch.
 */
export async function runCanvasInpaintChain(opts: {
  width: number;
  height: number;
  baseComposite: HTMLCanvasElement;
  steps: PlannedInpaintStep[];
  baseParams: GenerationParams;
  isRemoteAuthUpload: boolean;
  isNovelAi: boolean;
  controlnetLayer?: ActiveControlNetLayerInput | null;
  callbacks: CanvasInpaintChainCallbacks;
}): Promise<CanvasInpaintChainOutput> {
  const {
    width,
    height,
    baseComposite,
    steps,
    baseParams,
    isRemoteAuthUpload,
    isNovelAi,
    controlnetLayer,
    callbacks,
  } = opts;

  if (steps.length === 0) {
    throw new Error("No active mask or region steps to inpaint");
  }

  // Working full-resolution canvas updated sequentially across chain steps
  const workingCanvas = document.createElement("canvas");
  workingCanvas.width = width;
  workingCanvas.height = height;
  const wCtx = workingCanvas.getContext("2d")!;
  wCtx.drawImage(baseComposite, 0, 0, width, height);

  const unionAlpha = new Uint8Array(width * height);
  const touchedLayerIds = new Set<string>();
  const labels: string[] = [];

  let lastPromptId = "";
  let resolvedBaseSeed = baseParams.seed;
  const total = steps.length;
  const isMultiStep = total > 1;

  for (let i = 0; i < total; i++) {
    const step = steps[i];
    const isFinalOutput = i === total - 1;
    labels.push(step.label);
    for (const id of step.sourceLayerIds) touchedLayerIds.add(id);

    callbacks.onStep?.({ index: i, total, label: step.label });
    if (callbacks.shouldCancel?.()) {
      throw new Error("Canvas inpaint chain cancelled");
    }

    const buffers = await prepareInpaintStepBuffers({
      baseCanvas: workingCanvas,
      rawMaskAlpha: step.alpha,
      width,
      height,
      growMaskBy: step.growMaskBy,
      maskBlur: step.maskBlur,
      inpaintArea: step.inpaintArea,
      onlyMaskedPadding: step.onlyMaskedPadding,
      cropTargetSize: step.cropTargetSize,
      controlnetCanvas: controlnetLayer?.canvas ?? null,
    });

    // Accumulate full-canvas blend alpha for final patch extraction
    for (let p = 0; p < unionAlpha.length; p++) {
      if (buffers.blendAlphaFull[p] > unionAlpha[p]) {
        unionAlpha[p] = buffers.blendAlphaFull[p];
      }
    }

    const ts = Date.now();
    const [inputUpload, maskUpload, cnUpload] = await Promise.all([
      uploadImageBytes(
        buffers.inputPngBytes,
        `canvas_inpaint_step_${i}_${ts}.png`,
        isRemoteAuthUpload,
      ),
      uploadImageBytes(
        buffers.maskPngBytes,
        `canvas_inpaint_mask_${i}_${ts}.png`,
        isRemoteAuthUpload,
      ),
      buffers.controlnetPngBytes
        ? uploadImageBytes(
            buffers.controlnetPngBytes,
            `canvas_inpaint_cn_${i}_${ts}.png`,
            isRemoteAuthUpload,
          )
        : Promise.resolve(null),
    ]);

    if (callbacks.shouldCancel?.()) {
      throw new Error("Canvas inpaint chain cancelled");
    }

    let stepControlnet: ControlNetPayload | null = baseParams.controlnet ?? null;
    let stepControlnets: ControlNetPayload[] | undefined = baseParams.controlnets;
    if (controlnetLayer && cnUpload) {
      stepControlnet = {
        enabled: true,
        preset: controlnetLayer.preset,
        controlnet_model: controlnetLayer.controlnetModel,
        preprocessor: controlnetLayer.preprocessor,
        image: cnUpload.name,
        strength: controlnetLayer.strength,
        start_percent: controlnetLayer.startPercent,
        end_percent: controlnetLayer.endPercent,
      };
      stepControlnets = [
        stepControlnet,
        ...(baseParams.controlnets ?? []).filter((c) => c.enabled),
      ].slice(0, MAX_CONTROLNET_SLOTS);
    }

    // For Neo-Forge cropped passes, disable ComfyUI/Rust upscale & NovelAI focused_inpainting
    // so the returned image dimensions align cleanly with the planned crop box.
    const canRunFinalPostProcess = isFinalOutput && !buffers.cropPlan.isCropped;

    const stepParams: GenerationParams = {
      ...baseParams,
      mode: "inpainting",
      input_image: inputUpload.name,
      mask_image: maskUpload.name,
      // Pixel-space dilation was already applied above when building maskPngBytes
      grow_mask_by: 0,
      width: buffers.cropPlan.targetW,
      height: buffers.cropPlan.targetH,
      positive_prompt: step.positivePrompt,
      negative_prompt: step.negativePrompt,
      positive_regions: [],
      denoise: step.denoise,
      seed: i === 0 ? baseParams.seed : regionalChainStepSeed(resolvedBaseSeed, i - 1),
      controlnet: stepControlnet,
      ...(stepControlnets !== undefined ? { controlnets: stepControlnets } : {}),
      style_transfer_enabled: false,
      facefix_enabled: canRunFinalPostProcess && baseParams.facefix_enabled,
      detail_segments: canRunFinalPostProcess ? baseParams.detail_segments : [],
      upscale_enabled: canRunFinalPostProcess && baseParams.upscale_enabled,
      save_pre_upscale_image: canRunFinalPostProcess && baseParams.save_pre_upscale_image,
      ...(isNovelAi && baseParams.novelai && buffers.cropPlan.isCropped
        ? {
            novelai: {
              ...baseParams.novelai,
              focused_inpainting: false,
            },
          }
        : {}),
    };

    const submitResult = await callbacks.submit(stepParams, {
      index: i,
      total,
      label: step.label,
      isFinalOutput,
    });
    if (i === 0) {
      resolvedBaseSeed = submitResult.seed;
    }
    lastPromptId = submitResult.promptId;
    markCanvasManagedPrompt(submitResult.promptId);
    if (isMultiStep && !isFinalOutput) {
      suppressRegionalChainGallerySave(submitResult.promptId);
    }

    callbacks.onWaitingForOutput?.();
    let tempFilename: string;
    const waitOpts = { shouldCancel: callbacks.shouldCancel };
    try {
      tempFilename = await waitForPromptOutput(submitResult.promptId, 600_000, waitOpts);
      if (isFinalOutput) {
        await waitForPromptCompletion(submitResult.promptId, 600_000, waitOpts);
      }
    } finally {
      unmarkCanvasManagedPrompt(submitResult.promptId);
    }

    if (callbacks.shouldCancel?.()) {
      throw new Error("Canvas inpaint chain cancelled");
    }

    const outputBytes = await tempOutputToUploadBytes(tempFilename);
    await yieldToMainThread();
    const generatedImg = await loadImageFromBytes(outputBytes);

    await yieldToMainThread();
    const { fullCanvas, patchCanvas } = stitchInpaintOutput({
      baseCanvas: workingCanvas,
      generatedImg,
      cropPlan: buffers.cropPlan,
      blendAlphaCrop: buffers.blendAlphaCrop,
      preserveUnmasked: step.preserveUnmasked,
    });

    wCtx.clearRect(0, 0, width, height);
    wCtx.drawImage(fullCanvas, 0, 0, width, height);
    releaseCanvas(fullCanvas);
    releaseCanvas(patchCanvas);
    await yieldToMainThread();
  }

  // Extract combined transparent-background patch across all modified masks/regions
  const combinedPatchCanvas = document.createElement("canvas");
  combinedPatchCanvas.width = width;
  combinedPatchCanvas.height = height;
  const cpCtx = combinedPatchCanvas.getContext("2d")!;
  cpCtx.drawImage(workingCanvas, 0, 0, width, height);
  const unionAlphaCanvas = alphaToAlphaMaskCanvas(unionAlpha, width, height);
  cpCtx.globalCompositeOperation = "destination-in";
  cpCtx.drawImage(unionAlphaCanvas, 0, 0);
  cpCtx.globalCompositeOperation = "source-over";
  releaseCanvas(unionAlphaCanvas);

  // Encode sequentially with event-loop yields so WebKitGTK never freezes on finish.
  // Use fast WebP for the opaque full preview and crisp alpha PNG for the patch layer.
  await yieldToMainThread();
  const fullBlob = await canvasToFastPreviewBlob(workingCanvas, 0.94);
  releaseCanvas(workingCanvas);

  await yieldToMainThread();
  const patchBlob = await canvasToPngBlob(combinedPatchCanvas);
  releaseCanvas(combinedPatchCanvas);

  const fullPreviewUrl = URL.createObjectURL(fullBlob);
  const patchPreviewUrl = URL.createObjectURL(patchBlob);

  return {
    lastPromptId,
    seed: String(resolvedBaseSeed ?? ""),
    stepCount: total,
    fullPreviewUrl,
    patchPreviewUrl,
    width,
    height,
    label: labels.join(" → "),
    sourceLayerIds: [...touchedLayerIds],
  };
}
