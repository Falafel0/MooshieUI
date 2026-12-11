import { sam3SegmentImage, uploadImageBytes } from "../utils/api.js";
import type { InpaintAreaMode } from "../utils/inpaintCrop.js";
import { decodeSam3MaskToAlphaCanvas } from "../utils/sam3.js";
import { generation } from "./generation.svelte.js";
import { locale } from "./locale.svelte.js";

export type ToolType =
  | "brush"
  | "eraser"
  | "rectFill"
  | "lasso"
  | "sam3"
  | "eyedropper"
  | "move"
  | "view"
  | "transform";

export type CanvasLayerType = "raster" | "mask" | "controlnet" | "region";

export type RasterBlendMode =
  | "source-over"
  | "multiply"
  | "screen"
  | "overlay"
  | "soft-light"
  | "darken"
  | "lighten"
  | "color";

export type InpaintAcceptMode = "patch" | "raster";

export interface Sam3PointEntry {
  x: number;
  y: number;
  positive: boolean;
}

export interface MaskLayerSettings {
  enabled: boolean;
  color: string;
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

export interface RegionLayerSettings {
  enabled: boolean;
  color: string;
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

export interface ControlNetLayerSettings {
  enabled: boolean;
  preset: string | null;
  controlnetModel: string | null;
  preprocessor: string | null;
  strength: number;
  startPercent: number;
  endPercent: number;
  sourceImageName: string | null;
}

export interface RasterLayerSettings {
  blendMode: RasterBlendMode;
  isBase: boolean;
  origin: "base" | "paint" | "inpaint_patch" | "inpaint_full" | "import";
  imageUrl: string | null;
  uploadedInputName: string | null;
}

export interface CanvasLayer {
  id: string;
  name: string;
  type: CanvasLayerType;
  visible: boolean;
  opacity: number;
  locked: boolean;
  order: number;
  maskSettings?: MaskLayerSettings;
  regionSettings?: RegionLayerSettings;
  controlnetSettings?: ControlNetLayerSettings;
  rasterSettings?: RasterLayerSettings;
}

export interface BrushSettings {
  size: number;
  opacity: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  locked: boolean;
}

export interface CanvasStagingEntry {
  url: string;
  owned: boolean;
}

export interface InpaintResultCandidate {
  id: string;
  fullPreviewUrl: string;
  patchPreviewUrl: string | null;
  fullUploadedName: string | null;
  width: number;
  height: number;
  label: string;
  createdAt: number;
  sourceLayerIds: string[];
  owned: boolean;
}

export interface InpaintBaseSnapshot {
  previewUrl: string | null;
  uploadedInputName: string | null;
  width: number;
  height: number;
  maskSnapshotUrl: string | null;
  owned: boolean;
}

export interface LayerHydrationRequest {
  layerId: string;
  url: string;
  replace: boolean;
  tintAsMaskColor?: string;
}

export interface LayerDuplicateRequest {
  sourceId: string;
  targetId: string;
}

export interface LayerMergeRequest {
  sourceId: string;
  targetId: string;
}

export interface CanvasViewport {
  zoom: number;
  panX: number;
  panY: number;
}

export interface TransformState {
  isMoving: boolean;
  targetLayerId: string | null;
  startX: number;
  startY: number;
  deltaX: number;
  deltaY: number;
}

export const MASK_PALETTE = [
  "#ff3333",
  "#f97316",
  "#ec4899",
  "#ef4444",
  "#e11d48",
  "#fb7185",
];

export const REGION_PALETTE = [
  "#f59e0b",
  "#a855f7",
  "#10b981",
  "#3b82f6",
  "#06b6d4",
  "#84cc16",
];

export function defaultMaskSettings(index = 0): MaskLayerSettings {
  return {
    enabled: true,
    color: MASK_PALETTE[index % MASK_PALETTE.length],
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
  };
}

export function defaultRegionSettings(index = 0): RegionLayerSettings {
  return {
    enabled: true,
    color: REGION_PALETTE[index % REGION_PALETTE.length],
    prompt: "",
    negativePrompt: "",
    strength: 1.0,
    useCustomDenoise: false,
    denoise: 0.75,
    maskBlur: 8,
    inpaintArea: "only_masked",
    onlyMaskedPadding: 32,
    cropTargetSize: 1024,
  };
}

export function defaultControlNetSettings(): ControlNetLayerSettings {
  return {
    enabled: true,
    preset: null,
    controlnetModel: null,
    preprocessor: null,
    strength: 1.0,
    startPercent: 0.0,
    endPercent: 1.0,
    sourceImageName: null,
  };
}

export function defaultRasterSettings(
  origin: RasterLayerSettings["origin"] = "paint",
  isBase = false,
): RasterLayerSettings {
  return {
    blendMode: "source-over",
    isBase,
    origin,
    imageUrl: null,
    uploadedInputName: null,
  };
}

let nextLayerId = 0;
function genLayerId(): string {
  return `layer_${++nextLayerId}`;
}

let nextResultId = 0;
function genResultId(): string {
  return `res_${Date.now()}_${++nextResultId}`;
}

function cloneLayerSettings(layer: CanvasLayer): Pick<
  CanvasLayer,
  "maskSettings" | "regionSettings" | "controlnetSettings" | "rasterSettings"
> {
  return {
    maskSettings: layer.maskSettings ? { ...layer.maskSettings } : undefined,
    regionSettings: layer.regionSettings ? { ...layer.regionSettings } : undefined,
    controlnetSettings: layer.controlnetSettings ? { ...layer.controlnetSettings } : undefined,
    rasterSettings: layer.rasterSettings
      ? {
          ...layer.rasterSettings,
          isBase: false,
          origin: layer.rasterSettings.isBase ? "import" : layer.rasterSettings.origin,
        }
      : undefined,
  };
}

class CanvasStore {
  // Tool state
  activeTool = $state<ToolType>("brush");
  previousTool = $state<ToolType | null>(null);
  brushSettings = $state<BrushSettings>({ size: 20, opacity: 1 });
  foregroundColor = $state("#ffffff");
  backgroundColor = $state("#000000");

  // Layers
  layers = $state<CanvasLayer[]>([]);
  activeLayerId = $state<string | null>(null);
  expandedLayerSettingsId = $state<string | null>(null);

  // Per-layer pixel thumbnails (data URLs), keyed by layer id
  layerThumbnails = $state<Record<string, string>>({});

  // Queues consumed by CanvasStage
  pendingLayerHydrations = $state<LayerHydrationRequest[]>([]);
  pendingLayerDuplicates = $state<LayerDuplicateRequest[]>([]);
  pendingLayerMerges = $state<LayerMergeRequest[]>([]);
  private ownedBlobUrls = new Set<string>();

  // Canvas document dimensions
  canvasWidth = $state(1024);
  canvasHeight = $state(1024);

  // Viewport
  viewport = $state<CanvasViewport>({ zoom: 1, panX: 0, panY: 0 });

  // Bounding box (generation region)
  boundingBox = $state<BoundingBox>({ x: 0, y: 0, width: 1024, height: 1024, locked: false });

  // Mask overlay defaults
  maskOverlayColor = $state("#ff3333");
  maskOverlayOpacity = $state(0.45);
  maskOverlayVisible = $state(true);

  // SAM3 Magic Select state
  sam3Points = $state<Sam3PointEntry[]>([]);
  sam3TextPrompt = $state("");
  sam3Threshold = $state(0.5);
  sam3MaskBase64 = $state<string | null>(null);
  sam3MaskWidth = $state(0);
  sam3MaskHeight = $state(0);
  sam3Inverted = $state(false);
  sam3Running = $state(false);
  sam3Error = $state<string | null>(null);
  private _sam3RequestSeq = 0;
  private _sam3DebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private _sam3CompositeProvider: (() => HTMLCanvasElement | null) | null = null;
  private _sam3MaskApplier: ((alphaCanvas: HTMLCanvasElement) => Promise<void>) | null = null;

  // UI state
  isCanvasMode = $state(false);
  isPointerOverStage = $state(false);
  inpaintDrawMode = $state<"mask" | "regular">("mask");
  showGrid = $state(false);
  showRuleOfThirds = $state(false);
  showCheckerboard = $state(true);
  cursorPos = $state<{ x: number; y: number } | null>(null);
  referenceImageUrl = $state<string | null>(null);
  originalInpaintInputImageName = $state<string | null>(null);
  originalInpaintWidth = $state<number | null>(null);
  originalInpaintHeight = $state<number | null>(null);
  cleanInpaintInputImageName = $state<string | null>(null);
  preparedInpaintPreviewUrl = $state<string | null>(null);
  preparedInpaintOwned = $state(false);
  inpaintSourceVersion = $state(0);
  persistedMaskPreviewUrl = $state<string | null>(null);
  inpaintBaseHistory = $state<InpaintBaseSnapshot[]>([]);
  pendingMaskRestoreUrl = $state<string | null>(null);

  // Result Accept / Defer / Clear state
  pendingResult = $state<InpaintResultCandidate | null>(null);
  deferredResults = $state<InpaintResultCandidate[]>([]);
  previewingDeferredId = $state<string | null>(null);
  compareOriginal = $state(false);
  preferredAcceptMode = $state<InpaintAcceptMode>("patch");
  maskEditedSinceResult = $state(false);

  // Staging
  stagingImages = $state<CanvasStagingEntry[]>([]);
  stagingIndex = $state(0);
  isStagingActive = $state(false);

  // Move/transform
  transform = $state<TransformState>({
    isMoving: false,
    targetLayerId: null,
    startX: 0,
    startY: 0,
    deltaX: 0,
    deltaY: 0,
  });

  private _stageRef: any = null;

  setStageRef(stage: any) {
    this._stageRef = stage;
  }

  getStageRef(): any {
    return this._stageRef;
  }

  private trackOwnedUrl(url: string | null | undefined) {
    if (url && url.startsWith("blob:")) {
      this.ownedBlobUrls.add(url);
    }
  }

  private revokeOwnedUrl(url: string | null | undefined) {
    if (!url || !this.ownedBlobUrls.has(url)) return;
    this.ownedBlobUrls.delete(url);
    URL.revokeObjectURL(url);
  }

  private revokeCandidateUrls(
    candidate: InpaintResultCandidate | null | undefined,
    keepUrl?: string | null,
  ) {
    if (!candidate || !candidate.owned) return;
    if (candidate.fullPreviewUrl && candidate.fullPreviewUrl !== keepUrl) {
      URL.revokeObjectURL(candidate.fullPreviewUrl);
    }
    if (
      candidate.patchPreviewUrl &&
      candidate.patchPreviewUrl !== candidate.fullPreviewUrl &&
      candidate.patchPreviewUrl !== keepUrl
    ) {
      URL.revokeObjectURL(candidate.patchPreviewUrl);
    }
  }

  // SAM3 handlers
  setSam3Handlers(
    compositeProvider: (() => HTMLCanvasElement | null) | null,
    maskApplier: ((alphaCanvas: HTMLCanvasElement) => Promise<void>) | null,
  ) {
    this._sam3CompositeProvider = compositeProvider;
    this._sam3MaskApplier = maskApplier;
  }

  addSam3Point(x: number, y: number, positive: boolean, autoRun = true) {
    const px = Math.max(0, Math.min(this.canvasWidth - 1, Math.round(x)));
    const py = Math.max(0, Math.min(this.canvasHeight - 1, Math.round(y)));
    this.sam3Points = [...this.sam3Points, { x: px, y: py, positive }];
    this.sam3Error = null;
    if (autoRun) {
      this.scheduleSam3Run();
    }
  }

  toggleSam3Invert() {
    this.sam3Inverted = !this.sam3Inverted;
  }

  clearSam3Points() {
    if (this._sam3DebounceTimer) {
      clearTimeout(this._sam3DebounceTimer);
      this._sam3DebounceTimer = null;
    }
    this._sam3RequestSeq += 1;
    this.sam3Points = [];
    this.sam3MaskBase64 = null;
    this.sam3MaskWidth = 0;
    this.sam3MaskHeight = 0;
    this.sam3Inverted = false;
    this.sam3Running = false;
    this.sam3Error = null;
  }

  clearSam3() {
    this.clearSam3Points();
    this.sam3TextPrompt = "";
  }

  scheduleSam3Run(delayMs = 180) {
    if (this._sam3DebounceTimer) {
      clearTimeout(this._sam3DebounceTimer);
    }
    this._sam3DebounceTimer = setTimeout(() => {
      this._sam3DebounceTimer = null;
      void this.runSam3();
    }, delayMs);
  }

  async runSam3() {
    if (this._sam3DebounceTimer) {
      clearTimeout(this._sam3DebounceTimer);
      this._sam3DebounceTimer = null;
    }
    const positivePoints = this.sam3Points
      .filter((p) => p.positive)
      .map((p) => ({ x: p.x, y: p.y }));
    const negativePoints = this.sam3Points
      .filter((p) => !p.positive)
      .map((p) => ({ x: p.x, y: p.y }));
    const trimmedPrompt = this.sam3TextPrompt.trim();

    if (positivePoints.length === 0 && negativePoints.length === 0 && !trimmedPrompt) {
      this.sam3MaskBase64 = null;
      this.sam3Error = null;
      return;
    }

    const sourceCanvas = this._sam3CompositeProvider?.() ?? null;
    if (!sourceCanvas) {
      this.sam3Error = locale.t("canvas.editor_not_ready");
      return;
    }

    const reqSeq = ++this._sam3RequestSeq;
    this.sam3Running = true;
    this.sam3Error = null;

    try {
      const dataUrl = sourceCanvas.toDataURL("image/png");
      const commaIdx = dataUrl.indexOf(",");
      const imageBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
      const result = await sam3SegmentImage({
        imageBase64,
        positivePoints,
        negativePoints,
        textPrompt: trimmedPrompt || null,
        threshold: this.sam3Threshold,
      });
      if (reqSeq !== this._sam3RequestSeq) return;
      this.sam3MaskBase64 = result.mask_base64;
      this.sam3MaskWidth = result.width;
      this.sam3MaskHeight = result.height;
    } catch (err) {
      if (reqSeq !== this._sam3RequestSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.sam3Error = msg.replace(/^Error:\s*/, "");
    } finally {
      if (reqSeq === this._sam3RequestSeq) {
        this.sam3Running = false;
      }
    }
  }

  async applySam3ToMask() {
    if (!this.sam3MaskBase64 || !this._sam3MaskApplier) return;
    const alphaCanvas = await decodeSam3MaskToAlphaCanvas(
      this.sam3MaskBase64,
      this.canvasWidth,
      this.canvasHeight,
      this.sam3Inverted,
    );
    await this._sam3MaskApplier(alphaCanvas);
    this.clearSam3Points();
  }

  // Derived
  get activeLayer(): CanvasLayer | null {
    return this.layers.find((l) => l.id === this.activeLayerId) ?? null;
  }

  get baseLayer(): CanvasLayer | null {
    return this.layers.find((l) => l.type === "raster" && l.rasterSettings?.isBase) ?? null;
  }

  get visibleLayers(): CanvasLayer[] {
    return this.layers.filter((l) => l.visible).sort((a, b) => a.order - b.order);
  }

  get sortedLayers(): CanvasLayer[] {
    return [...this.layers].sort((a, b) => b.order - a.order);
  }

  get zoomPercent(): number {
    return Math.round(this.viewport.zoom * 100);
  }

  get activePreviewResult(): InpaintResultCandidate | null {
    if (this.previewingDeferredId) {
      const found = this.deferredResults.find((r) => r.id === this.previewingDeferredId);
      if (found) return found;
    }
    return this.pendingResult;
  }

  get pendingResultPreviewUrl(): string | null {
    return this.activePreviewResult?.fullPreviewUrl ?? null;
  }

  get canApplyInpaintResult(): boolean {
    return generation.mode === "inpainting" && this.activePreviewResult !== null;
  }

  get hasActiveOrDeferredResults(): boolean {
    return this.pendingResult !== null || this.deferredResults.length > 0;
  }

  // Colors
  swapColors() {
    const tmp = this.foregroundColor;
    this.foregroundColor = this.backgroundColor;
    this.backgroundColor = tmp;
  }

  resetColors() {
    this.foregroundColor = "#ffffff";
    this.backgroundColor = "#000000";
  }

  // Tools
  setTool(tool: ToolType) {
    if (tool !== this.activeTool) {
      this.previousTool = this.activeTool;
      this.activeTool = tool;
    }
  }

  restorePreviousTool() {
    if (this.previousTool) {
      this.activeTool = this.previousTool;
      this.previousTool = null;
    }
  }

  beginMove(layerId: string, startX: number, startY: number) {
    this.transform = {
      isMoving: true,
      targetLayerId: layerId,
      startX,
      startY,
      deltaX: 0,
      deltaY: 0,
    };
  }

  updateMove(currentX: number, currentY: number) {
    if (!this.transform.isMoving) return;
    this.transform = {
      ...this.transform,
      deltaX: currentX - this.transform.startX,
      deltaY: currentY - this.transform.startY,
    };
  }

  endMove() {
    this.transform = {
      isMoving: false,
      targetLayerId: null,
      startX: 0,
      startY: 0,
      deltaX: 0,
      deltaY: 0,
    };
  }

  private clearPreparedInpaintOverride() {
    if (this.preparedInpaintOwned && this.preparedInpaintPreviewUrl) {
      URL.revokeObjectURL(this.preparedInpaintPreviewUrl);
    }
    this.preparedInpaintPreviewUrl = null;
    this.preparedInpaintOwned = false;
  }

  private clearPendingInpaintResult() {
    this.revokeCandidateUrls(this.pendingResult);
    this.pendingResult = null;
    if (this.previewingDeferredId && !this.deferredResults.some((r) => r.id === this.previewingDeferredId)) {
      this.previewingDeferredId = null;
    }
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  private clearAllResults() {
    this.clearPendingInpaintResult();
    for (const item of this.deferredResults) {
      this.revokeCandidateUrls(item);
    }
    this.deferredResults = [];
    this.previewingDeferredId = null;
    this.compareOriginal = false;
  }

  setInpaintOriginalSource(
    source: {
      previewUrl: string;
      width: number;
      height: number;
      uploadedInputName: string | null;
    } | null,
  ) {
    this.cleanInpaintInputImageName = null;
    this.clearPreparedInpaintOverride();
    this.clearAllResults();
    this.clearInpaintBaseHistory();
    this.inpaintSourceVersion += 1;

    if (!source) {
      this.originalInpaintInputImageName = null;
      this.originalInpaintWidth = null;
      this.originalInpaintHeight = null;
      this.referenceImageUrl = null;
      return;
    }

    this.referenceImageUrl = source.previewUrl;
    this.originalInpaintInputImageName = source.uploadedInputName;
    this.originalInpaintWidth = source.width;
    this.originalInpaintHeight = source.height;
    generation.inputImage = source.uploadedInputName;
    generation.width = source.width;
    generation.height = source.height;
    this.clearMask();
    this.initCanvas(source.width, source.height, {
      previewUrl: source.previewUrl,
      uploadedInputName: source.uploadedInputName,
    });
  }

  /**
   * Hydrate the locked Base layer from the current input image without wiping
   * existing masks/regions/controlnets when dimensions already match.
   */
  ensureBaseLayerFromCurrentInput(
    previewUrl: string,
    width: number,
    height: number,
    uploadedInputName: string | null,
  ) {
    if (
      this.layers.length > 0 &&
      this.canvasWidth === width &&
      this.canvasHeight === height &&
      this.baseLayer
    ) {
      this.referenceImageUrl = previewUrl;
      this.originalInpaintInputImageName = uploadedInputName;
      this.originalInpaintWidth = width;
      this.originalInpaintHeight = height;
      this.updateRasterSettings(this.baseLayer.id, {
        imageUrl: previewUrl,
        uploadedInputName,
      });
      this.queueLayerHydration(this.baseLayer.id, previewUrl, true);
      return;
    }
    this.setInpaintOriginalSource({
      previewUrl,
      width,
      height,
      uploadedInputName,
    });
  }

  setPreparedInpaintOverride(source: {
    previewUrl: string;
    width: number;
    height: number;
    uploadedInputName: string | null;
    owned: boolean;
  }) {
    this.cleanInpaintInputImageName = null;
    this.clearPendingInpaintResult();
    const outgoingMask = this.snapshotInpaintMask();
    this.inpaintBaseHistory = [
      ...this.inpaintBaseHistory,
      {
        previewUrl: this.preparedInpaintPreviewUrl ?? this.referenceImageUrl,
        uploadedInputName: generation.inputImage,
        width: generation.width,
        height: generation.height,
        maskSnapshotUrl: outgoingMask,
        owned: this.preparedInpaintPreviewUrl ? this.preparedInpaintOwned : false,
      },
    ];

    this.preparedInpaintPreviewUrl = source.previewUrl;
    this.preparedInpaintOwned = source.owned;
    generation.inputImage = source.uploadedInputName;
    generation.width = source.width;
    generation.height = source.height;

    this.persistedMaskPreviewUrl = null;
    this.initCanvas(source.width, source.height, {
      previewUrl: source.previewUrl,
      uploadedInputName: source.uploadedInputName,
    });
    this.pendingMaskRestoreUrl = outgoingMask;
  }

  /**
   * Store a newly generated inpaint result for preview. Accepts either the full
   * `InpaintResultCandidate` (with both full stitched preview and isolated patch)
   * or the legacy App.svelte payload. Never clears layers or layer settings.
   */
  setPendingInpaintResult(
    source:
      | Omit<InpaintResultCandidate, "id" | "createdAt">
      | {
          previewUrl: string;
          width: number;
          height: number;
          uploadedInputName: string | null;
          owned: boolean;
        },
  ) {
    this.clearPendingInpaintResult();
    if ("fullPreviewUrl" in source) {
      this.pendingResult = {
        ...source,
        id: genResultId(),
        createdAt: Date.now(),
      };
    } else {
      this.pendingResult = {
        id: genResultId(),
        fullPreviewUrl: source.previewUrl,
        patchPreviewUrl: null,
        fullUploadedName: source.uploadedInputName,
        width: source.width,
        height: source.height,
        label: locale.t("canvas.inpaint_result_ready"),
        createdAt: Date.now(),
        sourceLayerIds: [],
        owned: source.owned,
      };
    }
    this.previewingDeferredId = null;
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  /**
   * Accept the pending (or selected deferred) inpaint result as either a
   * transparent change-region raster layer (`"patch"`) or a full raster layer
   * (`"raster"`), preserving all existing layers and per-layer settings.
   */
  acceptInpaintResult(
    mode: InpaintAcceptMode = this.preferredAcceptMode,
    candidateId?: string,
  ): string | null {
    const target = candidateId
      ? (this.deferredResults.find((r) => r.id === candidateId) ??
          (this.pendingResult?.id === candidateId ? this.pendingResult : null))
      : this.activePreviewResult;
    if (!target) return null;

    this.preferredAcceptMode = mode;

    const usePatch = mode === "patch" && !!target.patchPreviewUrl;
    const chosenUrl = usePatch ? target.patchPreviewUrl! : target.fullPreviewUrl;

    if (target.owned) {
      this.trackOwnedUrl(chosenUrl);
      this.revokeCandidateUrls(target, chosenUrl);
    }

    // Insert the new raster layer right above the topmost existing raster layer
    // so masks, regions, and ControlNet overlays remain stacked above rasters.
    const existingRasters = this.layers.filter((l) => l.type === "raster");
    const maxRasterOrder = existingRasters.reduce((m, l) => Math.max(m, l.order), -1);
    const insertOrder = maxRasterOrder + 1;

    this.layers = this.layers.map((l) =>
      l.order >= insertOrder ? { ...l, order: l.order + 1 } : l,
    );

    const patchCount =
      this.layers.filter(
        (l) => l.type === "raster" && !l.rasterSettings?.isBase,
      ).length + 1;
    const newId = genLayerId();
    const layerName = usePatch
      ? locale.t("canvas.layer.inpaint_patch", { n: String(patchCount) })
      : locale.t("canvas.layer.inpaint_raster", { n: String(patchCount) });

    const newLayer: CanvasLayer = {
      id: newId,
      name: layerName,
      type: "raster",
      visible: true,
      opacity: 1,
      locked: false,
      order: insertOrder,
      rasterSettings: {
        blendMode: "source-over",
        isBase: false,
        origin: usePatch ? "inpaint_patch" : "inpaint_full",
        imageUrl: chosenUrl,
        uploadedInputName: null,
      },
    };

    this.layers = [...this.layers, newLayer];
    this.queueLayerHydration(newId, chosenUrl, true);

    if (this.pendingResult?.id === target.id) {
      this.pendingResult = null;
    } else {
      this.deferredResults = this.deferredResults.filter((r) => r.id !== target.id);
      if (this.previewingDeferredId === target.id) {
        this.previewingDeferredId = null;
      }
    }

    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
    return newId;
  }

  /** Legacy alias kept for existing UI/keyboard callers. */
  applyInpaintResult() {
    this.acceptInpaintResult(this.preferredAcceptMode);
  }

  /** Move the current pending result into the deferred results tray without discarding it. */
  deferInpaintResult() {
    if (!this.pendingResult) return;
    const candidate = this.pendingResult;
    this.pendingResult = null;
    this.deferredResults = [...this.deferredResults, candidate];
    this.previewingDeferredId = null;
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  /** Toggle canvas preview of a specific deferred result (pass null to return to normal/pending). */
  previewDeferredResult(id: string | null) {
    if (id && !this.deferredResults.some((r) => r.id === id)) return;
    this.previewingDeferredId = this.previewingDeferredId === id ? null : id;
    this.compareOriginal = false;
  }

  /** Discard only the current un-accepted pending result; keep layers, settings, and deferred tray intact. */
  discardPendingResult() {
    this.clearPendingInpaintResult();
  }

  removeDeferredResult(id: string) {
    const target = this.deferredResults.find((r) => r.id === id);
    if (!target) return;
    this.revokeCandidateUrls(target);
    this.deferredResults = this.deferredResults.filter((r) => r.id !== id);
    if (this.previewingDeferredId === id) {
      this.previewingDeferredId = null;
      this.compareOriginal = false;
    }
  }

  clearDeferredResults() {
    for (const item of this.deferredResults) {
      this.revokeCandidateUrls(item);
    }
    this.deferredResults = [];
    this.previewingDeferredId = null;
    this.compareOriginal = false;
  }

  toggleCompareOriginal() {
    if (!this.activePreviewResult) return;
    this.compareOriginal = !this.compareOriginal;
  }

  markMaskEdited() {
    if (this.activePreviewResult && !this.maskEditedSinceResult) {
      this.maskEditedSinceResult = true;
    }
  }

  get shouldHideInpaintMask(): boolean {
    return (
      generation.mode === "inpainting" &&
      this.activePreviewResult !== null &&
      !this.compareOriginal &&
      !this.maskEditedSinceResult
    );
  }

  restoreOriginalInpaintSource() {
    if (!this.originalInpaintInputImageName || this.originalInpaintWidth == null || this.originalInpaintHeight == null) {
      return;
    }
    this.cleanInpaintInputImageName = null;
    this.clearPreparedInpaintOverride();
    this.clearAllResults();
    this.clearInpaintBaseHistory();
    generation.inputImage = this.originalInpaintInputImageName;
    generation.width = this.originalInpaintWidth;
    generation.height = this.originalInpaintHeight;
    this.clearMask();
    this.initCanvas(this.originalInpaintWidth, this.originalInpaintHeight, {
      previewUrl: this.referenceImageUrl ?? "",
      uploadedInputName: this.originalInpaintInputImageName,
    });
  }

  clearInpaintSession() {
    this.cleanInpaintInputImageName = null;
    this.clearMask();
    this.clearPreparedInpaintOverride();
    this.clearAllResults();
    this.clearInpaintBaseHistory();
    this.inpaintSourceVersion += 1;
    this.originalInpaintInputImageName = null;
    this.originalInpaintWidth = null;
    this.originalInpaintHeight = null;
    this.referenceImageUrl = null;
  }

  private clearInpaintBaseHistory() {
    for (const entry of this.inpaintBaseHistory) {
      if (entry.owned && entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    }
    this.inpaintBaseHistory = [];
  }

  undoInpaintBase() {
    if (!this.inpaintBaseHistory.length) return;
    this.cleanInpaintInputImageName = null;
    this.clearPendingInpaintResult();

    const entry = this.inpaintBaseHistory[this.inpaintBaseHistory.length - 1];
    this.inpaintBaseHistory = this.inpaintBaseHistory.slice(0, -1);

    if (this.preparedInpaintOwned && this.preparedInpaintPreviewUrl) {
      URL.revokeObjectURL(this.preparedInpaintPreviewUrl);
    }

    if (entry.previewUrl && entry.previewUrl === this.referenceImageUrl) {
      this.preparedInpaintPreviewUrl = null;
      this.preparedInpaintOwned = false;
    } else {
      this.preparedInpaintPreviewUrl = entry.previewUrl;
      this.preparedInpaintOwned = entry.owned;
    }

    generation.inputImage = entry.uploadedInputName;
    generation.width = entry.width;
    generation.height = entry.height;

    this.persistedMaskPreviewUrl = null;
    this.initCanvas(entry.width, entry.height, {
      previewUrl: entry.previewUrl ?? this.referenceImageUrl ?? "",
      uploadedInputName: entry.uploadedInputName,
    });
    this.pendingMaskRestoreUrl = entry.maskSnapshotUrl;
  }

  get canUndoInpaintBase(): boolean {
    return generation.mode === "inpainting" && this.inpaintBaseHistory.length > 0;
  }

  get currentPreparedInputImage(): string | null {
    if (generation.mode === "inpainting") {
      return this.preparedInpaintPreviewUrl;
    }
    return this.currentStagingImage;
  }

  get hasResettableInpaintSource(): boolean {
    return generation.mode === "inpainting" && !!this.referenceImageUrl && !!this.originalInpaintInputImageName;
  }

  get resettableInpaintPreviewImage(): string | null {
    if (generation.mode === "inpainting") {
      return this.preparedInpaintPreviewUrl ?? this.referenceImageUrl;
    }
    return this.currentStagingImage;
  }

  clearPreparedInputs() {
    if (generation.mode === "inpainting" && this.hasResettableInpaintSource) {
      this.restoreOriginalInpaintSource();
      return;
    }
    this.clearStaging();
  }

  dismissPreparedInput() {
    if (generation.mode === "inpainting" && this.currentPreparedInputImage) {
      this.restoreOriginalInpaintSource();
      return;
    }
    this.dismissCurrentStaging();
  }

  stageImage(url: string, options?: { owned?: boolean }) {
    if (!url) return;
    this.stagingImages = [
      ...this.stagingImages,
      {
        url,
        owned: options?.owned ?? false,
      },
    ];
    this.stagingIndex = this.stagingImages.length - 1;
    this.isStagingActive = this.stagingImages.length > 0;
  }

  stageBlob(blob: Blob) {
    this.stageImage(URL.createObjectURL(blob), { owned: true });
  }

  clearStaging() {
    for (const entry of this.stagingImages) {
      if (entry.owned) URL.revokeObjectURL(entry.url);
    }
    this.stagingImages = [];
    this.stagingIndex = 0;
    this.isStagingActive = false;
  }

  nextStaging() {
    if (!this.stagingImages.length) return;
    this.stagingIndex = (this.stagingIndex + 1) % this.stagingImages.length;
  }

  prevStaging() {
    if (!this.stagingImages.length) return;
    this.stagingIndex = (this.stagingIndex - 1 + this.stagingImages.length) % this.stagingImages.length;
  }

  dismissCurrentStaging() {
    if (!this.stagingImages.length) return;
    const current = this.stagingImages[this.stagingIndex];
    if (current?.owned) URL.revokeObjectURL(current.url);
    this.stagingImages = this.stagingImages.filter((_, index) => index !== this.stagingIndex);

    if (!this.stagingImages.length) {
      this.stagingIndex = 0;
      this.isStagingActive = false;
      return;
    }

    if (this.stagingIndex >= this.stagingImages.length) {
      this.stagingIndex = this.stagingImages.length - 1;
    }
    this.isStagingActive = true;
  }

  get currentStagingImage(): string | null {
    if (!this.stagingImages.length) return null;
    return this.stagingImages[this.stagingIndex]?.url ?? null;
  }

  get effectiveReferenceImage(): string | null {
    if (generation.mode === "inpainting") {
      if (this.activePreviewResult) return this.activePreviewResult.fullPreviewUrl;
      if (this.preparedInpaintPreviewUrl) return this.preparedInpaintPreviewUrl;
    }
    return this.currentStagingImage ?? this.referenceImageUrl;
  }

  setReferenceImage(url: string | null) {
    this.referenceImageUrl = url;
  }

  setPersistedMaskPreview(url: string | null) {
    this.persistedMaskPreviewUrl = url;
  }

  clearMask() {
    generation.maskImage = null;
    this.persistedMaskPreviewUrl = null;

    if (!this._stageRef) return;
    const stageLayers = this._stageRef.getLayers?.() ?? [];
    for (const layerMeta of this.layers.filter((l) => l.type === "mask" && !l.locked)) {
      const layer = stageLayers.find((l: any) => l.id?.() === layerMeta.id);
      layer?.destroyChildren?.();
      layer?.batchDraw?.();
      this.clearLayerThumbnail(layerMeta.id);
    }
  }

  snapshotInpaintMask(): string | null {
    const stage = this._stageRef;
    if (!stage) return null;

    const maskMetas = this.layers.filter((l) => l.type === "mask");
    if (!maskMetas.length) return null;

    const stageLayers = stage.getLayers?.() ?? [];
    const offscreen = document.createElement("canvas");
    offscreen.width = this.canvasWidth;
    offscreen.height = this.canvasHeight;
    const ctx = offscreen.getContext("2d");
    if (!ctx) return null;

    let drew = false;
    for (const meta of maskMetas) {
      const layer = stageLayers.find((l: any) => l.id?.() === meta.id);
      if (!layer) continue;

      const origScale = layer.scaleX();
      const origX = layer.x();
      const origY = layer.y();
      const origOpacity = layer.opacity();
      const origVisible = layer.visible();
      layer.scaleX(1);
      layer.scaleY(1);
      layer.x(0);
      layer.y(0);
      layer.opacity(1);
      layer.visible(true);
      try {
        const layerCanvas = layer.toCanvas({
          pixelRatio: 1,
          width: this.canvasWidth,
          height: this.canvasHeight,
        });
        ctx.drawImage(layerCanvas, 0, 0);
        drew = true;
      } catch (error) {
        console.error("Failed to snapshot inpaint mask:", error);
      } finally {
        layer.scaleX(origScale);
        layer.scaleY(origScale);
        layer.x(origX);
        layer.y(origY);
        layer.opacity(origOpacity);
        layer.visible(origVisible);
      }
    }

    if (!drew) return null;

    const data = ctx.getImageData(0, 0, offscreen.width, offscreen.height).data;
    let hasPixels = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        hasPixels = true;
        break;
      }
    }
    if (!hasPixels) return null;

    return offscreen.toDataURL("image/png");
  }

  setInpaintDrawMode(mode: "mask" | "regular") {
    this.inpaintDrawMode = mode;
    if (mode === "mask") {
      this.focusOrCreateLayerType("mask");
    } else {
      const unlockedRaster = this.layers.find(
        (l) => l.type === "raster" && !l.locked && !l.rasterSettings?.isBase,
      );
      if (unlockedRaster) {
        this.activeLayerId = unlockedRaster.id;
      } else {
        this.addLayer("raster");
      }
    }
  }

  /** Activate the topmost unlocked layer of `type`, or create one if none exists. */
  focusOrCreateLayerType(type: CanvasLayerType): string {
    const current = this.activeLayer;
    if (current && current.type === type && !current.locked) {
      return current.id;
    }
    const candidates = this.layers
      .filter((l) => l.type === type && !l.locked)
      .sort((a, b) => b.order - a.order);
    if (candidates.length > 0) {
      this.activeLayerId = candidates[0].id;
      return candidates[0].id;
    }
    return this.addLayer(type);
  }

  sendActiveLayerToMask(): boolean {
    if (!this._stageRef || !this.activeLayerId) return false;

    const sourceLayerMeta = this.layers.find((l) => l.id === this.activeLayerId);
    if (!sourceLayerMeta || sourceLayerMeta.rasterSettings?.isBase) return false;

    let maskLayerMeta = this.layers.find((l) => l.type === "mask" && !l.locked);
    if (!maskLayerMeta) {
      const newId = this.addLayer("mask", locale.t("canvas.layer.inpaint_mask"));
      maskLayerMeta = this.layers.find((l) => l.id === newId) ?? undefined;
    }
    if (!maskLayerMeta) return false;

    if (sourceLayerMeta.id === maskLayerMeta.id) {
      this.activeLayerId = maskLayerMeta.id;
      return true;
    }

    const stageLayers = this._stageRef.getLayers?.() ?? [];
    const sourceLayer = stageLayers.find((layer: any) => layer.id?.() === sourceLayerMeta.id);
    const maskLayer = stageLayers.find((layer: any) => layer.id?.() === maskLayerMeta.id);
    if (!sourceLayer || !maskLayer) return false;

    const targetColor = maskLayerMeta.maskSettings?.color ?? this.maskOverlayColor;
    const sourceNodes = sourceLayer.getChildren?.() ?? [];
    if (!sourceNodes.length) return false;

    for (const node of sourceNodes) {
      const gco = node.globalCompositeOperation?.();
      if (gco === "destination-out") continue;

      const clone = node.clone?.();
      if (!clone) continue;

      clone.globalCompositeOperation?.("source-over");
      clone.opacity?.(1);

      if (clone.stroke && typeof clone.stroke === "function") {
        clone.stroke(targetColor);
      }
      if (clone.fill && typeof clone.fill === "function") {
        clone.fill(targetColor);
      }

      maskLayer.add(clone);
    }

    sourceLayer.destroyChildren?.();
    sourceLayer.batchDraw?.();
    maskLayer.batchDraw?.();

    this.activeLayerId = maskLayerMeta.id;
    return true;
  }

  // Brush
  adjustBrushSize(delta: number) {
    this.brushSettings = {
      ...this.brushSettings,
      size: Math.max(1, Math.min(500, this.brushSettings.size + delta)),
    };
  }

  // Layer pixel queues
  queueLayerHydration(
    layerId: string,
    url: string,
    replace = true,
    tintAsMaskColor?: string,
  ) {
    if (!url) return;
    this.pendingLayerHydrations = [
      ...this.pendingLayerHydrations,
      { layerId, url, replace, tintAsMaskColor },
    ];
  }

  importImageToLayer(
    layerId: string,
    url: string,
    opts?: { replace?: boolean; tintAsMaskColor?: string },
  ) {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.locked) return;
    if (layer.type === "raster" && layer.rasterSettings) {
      this.updateRasterSettings(layerId, { imageUrl: url });
    }
    this.queueLayerHydration(
      layerId,
      url,
      opts?.replace ?? true,
      opts?.tintAsMaskColor,
    );
  }

  consumeLayerHydrations(): LayerHydrationRequest[] {
    if (this.pendingLayerHydrations.length === 0) return [];
    const items = this.pendingLayerHydrations;
    this.pendingLayerHydrations = [];
    return items;
  }

  consumeLayerDuplicates(): LayerDuplicateRequest[] {
    if (this.pendingLayerDuplicates.length === 0) return [];
    const items = this.pendingLayerDuplicates;
    this.pendingLayerDuplicates = [];
    return items;
  }

  consumeLayerMerges(): LayerMergeRequest[] {
    if (this.pendingLayerMerges.length === 0) return [];
    const items = this.pendingLayerMerges;
    this.pendingLayerMerges = [];
    return items;
  }

  // Layers CRUD
  canDeleteLayer(id: string): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    if (layer.rasterSettings?.isBase) return false;
    return this.layers.length > 1;
  }

  canMergeLayerDown(id: string): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer || layer.type !== "raster" || layer.rasterSettings?.isBase || layer.locked) {
      return false;
    }
    const rasters = this.layers
      .filter((l) => l.type === "raster")
      .sort((a, b) => a.order - b.order);
    const idx = rasters.findIndex((l) => l.id === id);
    if (idx <= 0) return false;
    const below = rasters[idx - 1];
    return !below.locked && !below.rasterSettings?.isBase;
  }

  mergeLayerDown(id: string) {
    if (!this.canMergeLayerDown(id)) return;
    const rasters = this.layers
      .filter((l) => l.type === "raster")
      .sort((a, b) => a.order - b.order);
    const idx = rasters.findIndex((l) => l.id === id);
    const target = rasters[idx - 1];
    if (!target) return;
    this.pendingLayerMerges = [
      ...this.pendingLayerMerges,
      { sourceId: id, targetId: target.id },
    ];
  }

  addLayer(type: CanvasLayerType = "raster", name?: string): string {
    const id = genLayerId();
    const sameTypeCount = this.layers.filter((l) => l.type === type).length;

    let defaultName = name;
    if (!defaultName) {
      switch (type) {
        case "mask":
          defaultName =
            sameTypeCount === 0
              ? locale.t("canvas.layer.inpaint_mask")
              : locale.t("canvas.layer.mask_n", { n: String(sameTypeCount + 1) });
          break;
        case "region":
          defaultName = locale.t("canvas.layer.region_n", {
            n: String(sameTypeCount + 1),
          });
          break;
        case "controlnet":
          defaultName = locale.t("canvas.layer.controlnet_n", {
            n: String(sameTypeCount + 1),
          });
          break;
        default:
          defaultName = locale.t("canvas.layer.raster", {
            n: String(sameTypeCount + 1),
          });
      }
    }

    // Place raster layers below overlay layers (controlnet/region/mask) by default
    let insertOrder = this.layers.reduce((max, l) => Math.max(max, l.order), -1) + 1;
    if (type === "raster") {
      const maxRasterOrder = this.layers
        .filter((l) => l.type === "raster")
        .reduce((max, l) => Math.max(max, l.order), -1);
      insertOrder = maxRasterOrder + 1;
      this.layers = this.layers.map((l) =>
        l.order >= insertOrder ? { ...l, order: l.order + 1 } : l,
      );
    }

    const layer: CanvasLayer = {
      id,
      name: defaultName,
      type,
      visible: true,
      opacity: type === "mask" ? 0.5 : type === "region" ? 0.4 : 1,
      locked: false,
      order: insertOrder,
      ...(type === "mask" ? { maskSettings: defaultMaskSettings(sameTypeCount) } : {}),
      ...(type === "region" ? { regionSettings: defaultRegionSettings(sameTypeCount) } : {}),
      ...(type === "controlnet" ? { controlnetSettings: defaultControlNetSettings() } : {}),
      ...(type === "raster" ? { rasterSettings: defaultRasterSettings("paint", false) } : {}),
    };

    this.layers = [...this.layers, layer];
    this.activeLayerId = id;
    return id;
  }

  removeLayer(id: string) {
    const removed = this.layers.find((l) => l.id === id);
    if (!removed || removed.rasterSettings?.isBase) return;

    if (removed.rasterSettings?.imageUrl) {
      this.revokeOwnedUrl(removed.rasterSettings.imageUrl);
    }

    this.layers = this.layers.filter((l) => l.id !== id);
    this.clearLayerThumbnail(id);
    if (this.expandedLayerSettingsId === id) {
      this.expandedLayerSettingsId = null;
    }

    if (this.activeLayerId === id) {
      if (this.layers.length === 0) {
        this.activeLayerId = null;
      } else {
        const unlocked = this.layers.filter((l) => !l.locked);
        const pool = unlocked.length > 0 ? unlocked : this.layers;
        const nearest = pool.reduce((best, l) =>
          Math.abs(l.order - removed.order) < Math.abs(best.order - removed.order) ? l : best,
        );
        this.activeLayerId = nearest.id;
      }
    }
  }

  setLayerThumbnail(id: string, dataUrl: string) {
    this.layerThumbnails = { ...this.layerThumbnails, [id]: dataUrl };
  }

  clearLayerThumbnail(id: string) {
    if (!(id in this.layerThumbnails)) return;
    const next = { ...this.layerThumbnails };
    delete next[id];
    this.layerThumbnails = next;
  }

  duplicateLayer(id: string): string | null {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return null;
    const newId = genLayerId();
    const maxOrder = this.layers.reduce((max, l) => Math.max(max, l.order), -1);
    const clonedSettings = cloneLayerSettings(layer);
    this.layers = [
      ...this.layers,
      {
        ...layer,
        ...clonedSettings,
        id: newId,
        name: `${layer.name} copy`,
        locked: false,
        order: maxOrder + 1,
      },
    ];
    this.pendingLayerDuplicates = [
      ...this.pendingLayerDuplicates,
      { sourceId: id, targetId: newId },
    ];
    this.activeLayerId = newId;
    return newId;
  }

  reorderLayer(id: string, direction: "up" | "down") {
    const target = this.layers.find((l) => l.id === id);
    if (!target || target.rasterSettings?.isBase) return;

    const sorted = [...this.layers].sort((a, b) => a.order - b.order);
    const idx = sorted.findIndex((l) => l.id === id);
    if (idx < 0) return;

    const swapIdx = direction === "up" ? idx + 1 : idx - 1;
    if (swapIdx < 0 || swapIdx >= sorted.length) return;
    if (sorted[swapIdx].rasterSettings?.isBase) return;

    const tmpOrder = sorted[idx].order;
    sorted[idx].order = sorted[swapIdx].order;
    sorted[swapIdx].order = tmpOrder;

    this.layers = [...sorted];
  }

  renameLayer(id: string, name: string) {
    this.layers = this.layers.map((l) => (l.id === id ? { ...l, name } : l));
  }

  toggleLayerVisibility(id: string) {
    this.layers = this.layers.map((l) => (l.id === id ? { ...l, visible: !l.visible } : l));
  }

  setLayerOpacity(id: string, opacity: number) {
    const clamped = Math.max(0, Math.min(1, opacity));
    this.layers = this.layers.map((l) => (l.id === id ? { ...l, opacity: clamped } : l));
  }

  toggleLayerLock(id: string) {
    const target = this.layers.find((l) => l.id === id);
    if (!target || target.rasterSettings?.isBase) return;
    this.layers = this.layers.map((l) => (l.id === id ? { ...l, locked: !l.locked } : l));
  }

  setActiveLayer(id: string) {
    this.activeLayerId = id;
  }

  toggleLayerSettings(id: string) {
    this.expandedLayerSettingsId = this.expandedLayerSettingsId === id ? null : id;
  }

  updateMaskSettings(id: string, patch: Partial<MaskLayerSettings>) {
    this.layers = this.layers.map((l) =>
      l.id === id && l.type === "mask"
        ? { ...l, maskSettings: { ...(l.maskSettings ?? defaultMaskSettings()), ...patch } }
        : l,
    );
  }

  updateRegionSettings(id: string, patch: Partial<RegionLayerSettings>) {
    this.layers = this.layers.map((l) =>
      l.id === id && l.type === "region"
        ? { ...l, regionSettings: { ...(l.regionSettings ?? defaultRegionSettings()), ...patch } }
        : l,
    );
  }

  updateControlNetSettings(id: string, patch: Partial<ControlNetLayerSettings>) {
    this.layers = this.layers.map((l) =>
      l.id === id && l.type === "controlnet"
        ? {
            ...l,
            controlnetSettings: {
              ...(l.controlnetSettings ?? defaultControlNetSettings()),
              ...patch,
            },
          }
        : l,
    );
  }

  updateRasterSettings(id: string, patch: Partial<RasterLayerSettings>) {
    this.layers = this.layers.map((l) =>
      l.id === id && l.type === "raster"
        ? { ...l, rasterSettings: { ...(l.rasterSettings ?? defaultRasterSettings()), ...patch } }
        : l,
    );
  }

  clearLayer(id: string) {
    const meta = this.layers.find((l) => l.id === id);
    if (!meta || meta.locked || meta.rasterSettings?.isBase) return;
    if (!this._stageRef) return;
    const layers = this._stageRef.getLayers();
    for (const kLayer of layers) {
      if (kLayer.id() === id) {
        kLayer.destroyChildren();
        kLayer.batchDraw();
        this.clearLayerThumbnail(id);
        break;
      }
    }
  }

  // Viewport
  zoomIn() {
    this.setZoom(Math.min(20, this.viewport.zoom * 1.2));
  }

  zoomOut() {
    this.setZoom(Math.max(0.05, this.viewport.zoom / 1.2));
  }

  setZoom(zoom: number, centerX?: number, centerY?: number) {
    const oldZoom = this.viewport.zoom;
    const newZoom = Math.max(0.05, Math.min(20, zoom));

    if (centerX !== undefined && centerY !== undefined) {
      const scale = newZoom / oldZoom;
      this.viewport = {
        zoom: newZoom,
        panX: centerX - (centerX - this.viewport.panX) * scale,
        panY: centerY - (centerY - this.viewport.panY) * scale,
      };
    } else {
      this.viewport = { ...this.viewport, zoom: newZoom };
    }
  }

  zoomToFit(containerWidth: number, containerHeight: number) {
    const scaleX = containerWidth / this.canvasWidth;
    const scaleY = containerHeight / this.canvasHeight;
    const zoom = Math.min(scaleX, scaleY) * 0.9;
    this.viewport = {
      zoom,
      panX: (containerWidth - this.canvasWidth * zoom) / 2,
      panY: (containerHeight - this.canvasHeight * zoom) / 2,
    };
  }

  resetZoom() {
    this.viewport = { zoom: 1, panX: 0, panY: 0 };
  }

  // Canvas init — creates locked Base raster layer + initial Mask layer
  initCanvas(
    width: number,
    height: number,
    baseSource?: { previewUrl: string; uploadedInputName: string | null },
  ) {
    this.clearSam3();
    for (const url of [...this.ownedBlobUrls]) {
      this.revokeOwnedUrl(url);
    }

    this.canvasWidth = width;
    this.canvasHeight = height;
    this.layers = [];
    this.activeLayerId = null;
    this.expandedLayerSettingsId = null;
    this.layerThumbnails = {};
    this.pendingLayerHydrations = [];
    this.pendingLayerDuplicates = [];
    this.pendingLayerMerges = [];

    const resolvedUrl = baseSource?.previewUrl || this.preparedInpaintPreviewUrl || this.referenceImageUrl;
    const resolvedInputName = baseSource?.uploadedInputName ?? generation.inputImage ?? this.originalInpaintInputImageName;

    const baseId = genLayerId();
    const maskId = genLayerId();

    const baseLayer: CanvasLayer = {
      id: baseId,
      name: locale.t("canvas.layer.base_image"),
      type: "raster",
      visible: true,
      opacity: 1,
      locked: true,
      order: 0,
      rasterSettings: {
        blendMode: "source-over",
        isBase: true,
        origin: "base",
        imageUrl: resolvedUrl ?? null,
        uploadedInputName: resolvedInputName ?? null,
      },
    };

    const maskLayer: CanvasLayer = {
      id: maskId,
      name: locale.t("canvas.layer.inpaint_mask"),
      type: "mask",
      visible: true,
      opacity: 0.5,
      locked: false,
      order: 1,
      maskSettings: defaultMaskSettings(0),
    };

    this.layers = [baseLayer, maskLayer];
    this.activeLayerId = maskId;
    this.inpaintDrawMode = "mask";

    if (resolvedUrl) {
      this.queueLayerHydration(baseId, resolvedUrl, true);
    }

    this.boundingBox = { x: 0, y: 0, width, height, locked: false };
  }

  // Export
  async exportLayerAsImage(
    layerCanvas: HTMLCanvasElement,
    filename: string,
  ): Promise<{ name: string; subfolder: string; type: string }> {
    const blob = await new Promise<Blob>((resolve) => {
      layerCanvas.toBlob((b) => resolve(b!), "image/png");
    });
    const arrayBuffer = await blob.arrayBuffer();
    const bytes = Array.from(new Uint8Array(arrayBuffer));
    return uploadImageBytes(bytes, filename, generation.isNovelAi || generation.isComfyPartner);
  }

  async syncMaskToGeneration(
    maskCanvas: HTMLCanvasElement | null,
    uploadToComfy: boolean = true,
  ): Promise<boolean> {
    if (!maskCanvas) {
      generation.maskImage = null;
      this.persistedMaskPreviewUrl = null;
      return false;
    }

    const ctx = maskCanvas.getContext("2d")!;
    const data = ctx.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
    let hasMask = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        hasMask = true;
        break;
      }
    }

    if (!hasMask) {
      generation.maskImage = null;
      this.persistedMaskPreviewUrl = null;
      return false;
    }

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = maskCanvas.width;
    exportCanvas.height = maskCanvas.height;
    const exportCtx = exportCanvas.getContext("2d")!;
    const imgData = exportCtx.createImageData(exportCanvas.width, exportCanvas.height);
    const pixels = imgData.data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (data[i + 3] >= 16) {
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
        pixels[i + 3] = 255;
      } else {
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
        pixels[i + 3] = 255;
      }
    }
    exportCtx.putImageData(imgData, 0, 0);

    if (uploadToComfy) {
      this.persistedMaskPreviewUrl = exportCanvas.toDataURL("image/png");
      const result = await this.exportLayerAsImage(exportCanvas, "canvas_mask.png");
      generation.maskImage = result.name;
    }

    return true;
  }

  // Legacy sync used by pausedEdit / non-chain paths
  async syncToGeneration(
    getRasterComposite: () => HTMLCanvasElement | null,
    getMaskCanvas: () => HTMLCanvasElement | null,
  ) {
    const rasterCanvas = getRasterComposite();
    const maskCanvas = getMaskCanvas();
    const isInpainting = generation.mode === "inpainting";

    let hasRaster = false;
    let hasMask = false;

    if (isInpainting) {
      let hasRasterPaint = false;
      if (rasterCanvas) {
        const ctx = rasterCanvas.getContext("2d")!;
        const data = ctx.getImageData(0, 0, rasterCanvas.width, rasterCanvas.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > 0) {
            hasRasterPaint = true;
            break;
          }
        }
      }

      if (hasRasterPaint && rasterCanvas) {
        const result = await this.exportLayerAsImage(rasterCanvas, "canvas_inpaint_composite.png");
        generation.inputImage = result.name;
        hasRaster = true;
      } else if (generation.inputImage) {
        hasRaster = true;
      }
    } else {
      if (rasterCanvas) {
        const ctx = rasterCanvas.getContext("2d")!;
        const data = ctx.getImageData(0, 0, rasterCanvas.width, rasterCanvas.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > 0) {
            hasRaster = true;
            break;
          }
        }
        if (hasRaster) {
          const result = await this.exportLayerAsImage(rasterCanvas, "canvas_input.png");
          generation.inputImage = result.name;
        }
      }

      if (!hasRaster && this.currentStagingImage) {
        const response = await fetch(this.currentStagingImage);
        const blob = await response.blob();
        const arrayBuffer = await blob.arrayBuffer();
        const bytes = Array.from(new Uint8Array(arrayBuffer));
        const result = await uploadImageBytes(
          bytes,
          "staged_input.png",
          generation.isNovelAi || generation.isComfyPartner,
        );
        generation.inputImage = result.name;
        hasRaster = true;
      }
    }

    hasMask = await this.syncMaskToGeneration(maskCanvas, true);

    if (generation.mode === "inpainting") {
      generation.mode = "inpainting";
    } else if (generation.mode === "img2img") {
      generation.mode = "img2img";
    } else if (hasRaster && hasMask) {
      generation.mode = "inpainting";
    } else if (hasRaster) {
      generation.mode = "img2img";
    } else {
      generation.mode = "txt2img";
    }

    generation.width = this.boundingBox.width;
    generation.height = this.boundingBox.height;
  }
}

export const canvas = new CanvasStore();
