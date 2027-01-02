import { sam3SegmentImage, uploadImageBytes } from "../utils/api.js";
import type { InpaintAreaMode } from "../utils/inpaintCrop.js";
import { decodeSam3MaskToAlphaCanvas, hasSam3Checkpoint } from "../utils/sam3.js";
import {
  clearCanvasRecovery,
  peekCanvasRecoverySummary,
  type CanvasRecoverySummary,
} from "../utils/workspaceRecovery.js";
import { canvasHistory } from "./canvasHistory.svelte.js";
import { generation } from "./generation.svelte.js";
import { locale } from "./locale.svelte.js";
import { models } from "./models.svelte.js";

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

export type InpaintAcceptMode = "patch" | "raster" | "replace_base";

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
  seed?: string;
  batchIndex?: number;
  batchTotal?: number;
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
  fitRequestCount = $state(0);
  private _cachedLayerCanvases = new Map<string, HTMLCanvasElement>();
  private _thumbRefresher: ((layerId: string) => void) | null = null;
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
  recoverableDraft = $state<CanvasRecoverySummary | null>(null);
  pendingRecoveryRestore = $state(false);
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

  // Result Accept / Defer / Clear state — single ordered queue supporting batch & sequence
  resultQueue = $state<InpaintResultCandidate[]>([]);
  activeResultId = $state<string | null>(null);
  previewOpacity = $state(1);
  previewMode = $state<"full" | "patch">("full");
  inpaintBatchProgress = $state<{ current: number; total: number | null; active: boolean }>({
    current: 0,
    total: null,
    active: false,
  });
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

  setThumbRefresher(cb: ((layerId: string) => void) | null) {
    this._thumbRefresher = cb;
  }

  cacheLayerCanvas(id: string, c: HTMLCanvasElement) {
    const prev = this._cachedLayerCanvases.get(id);
    if (prev && prev !== c) {
      prev.width = 0;
      prev.height = 0;
    }
    this._cachedLayerCanvases.set(id, c);
  }

  consumeCachedLayerCanvases(): Map<string, HTMLCanvasElement> {
    const out = new Map(this._cachedLayerCanvases);
    this._cachedLayerCanvases.clear();
    return out;
  }

  deleteCachedLayerCanvas(id: string) {
    const prev = this._cachedLayerCanvases.get(id);
    if (!prev) return;
    prev.width = 0;
    prev.height = 0;
    this._cachedLayerCanvases.delete(id);
  }

  clearCachedLayerCanvases() {
    for (const c of this._cachedLayerCanvases.values()) {
      c.width = 0;
      c.height = 0;
    }
    this._cachedLayerCanvases.clear();
  }

  get sam3Installed(): boolean {
    return hasSam3Checkpoint(models.checkpoints);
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

  get baseImageUrl(): string | null {
    return this.baseLayer?.rasterSettings?.imageUrl ?? this.referenceImageUrl ?? null;
  }

  get pendingResult(): InpaintResultCandidate | null {
    if (this.resultQueue.length === 0) return null;
    if (this.activeResultId) {
      return this.resultQueue.find((r) => r.id === this.activeResultId) ?? null;
    }
    return null;
  }

  get deferredResults(): InpaintResultCandidate[] {
    const activeId = this.pendingResult?.id ?? null;
    return this.resultQueue.filter((r) => r.id !== activeId);
  }

  get previewingDeferredId(): string | null {
    return null;
  }

  get activePreviewResult(): InpaintResultCandidate | null {
    return this.pendingResult;
  }

  get activePreviewUrl(): string | null {
    const active = this.activePreviewResult;
    if (!active) return null;
    if (this.previewMode === "patch" && active.patchPreviewUrl) {
      return active.patchPreviewUrl;
    }
    return active.fullPreviewUrl;
  }

  get pendingResultPreviewUrl(): string | null {
    return this.activePreviewUrl;
  }

  get canApplyInpaintResult(): boolean {
    return generation.mode === "inpainting" && this.activePreviewResult !== null;
  }

  get hasActiveOrDeferredResults(): boolean {
    return this.resultQueue.length > 0;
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
    this.discardInpaintResult(this.activeResultId ?? undefined);
  }

  clearAllResults() {
    for (const item of this.resultQueue) {
      this.revokeCandidateUrls(item);
    }
    this.resultQueue = [];
    this.activeResultId = null;
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  /**
   * Single source of truth for Input Image == Base Image.
   * Updates the locked Base Image layer, thumbnail, and `generation.inputImage`
   * together without wiping masks, regions, ControlNet, or other raster layers.
   */
  setBaseLayerImage(opts: {
    previewUrl: string | null;
    uploadedInputName: string | null;
    width?: number;
    height?: number;
    preserveLayers?: boolean;
    markAsOriginal?: boolean;
  }) {
    const nextUrl = opts.previewUrl;
    const nextName = opts.uploadedInputName;
    const preserveLayers = opts.preserveLayers !== false;

    if (!nextUrl) {
      this.referenceImageUrl = null;
      generation.inputImage = null;
      if (opts.markAsOriginal !== false) {
        this.originalInpaintInputImageName = null;
        this.originalInpaintWidth = null;
        this.originalInpaintHeight = null;
      }
      const base = this.baseLayer;
      if (base) {
        this.deleteCachedLayerCanvas(base.id);
        this.updateRasterSettings(base.id, {
          imageUrl: null,
          uploadedInputName: null,
        });
        this.clearLayerThumbnail(base.id);
        const kLayer = this._stageRef?.getLayers?.().find((l: any) => l.id?.() === base.id);
        if (kLayer) {
          kLayer.destroyChildren?.();
          kLayer.batchDraw?.();
        }
      }
      return;
    }

    const w = opts.width ?? this.canvasWidth;
    const h = opts.height ?? this.canvasHeight;

    this.referenceImageUrl = nextUrl;
    generation.inputImage = nextName;
    if (opts.markAsOriginal !== false) {
      this.originalInpaintInputImageName = nextName;
      this.originalInpaintWidth = w;
      this.originalInpaintHeight = h;
    }

    if (this.layers.length === 0 || !preserveLayers) {
      this.initCanvas(w, h, {
        previewUrl: nextUrl,
        uploadedInputName: nextName,
      });
      const createdBase = this.baseLayer;
      if (createdBase) this.setLayerThumbnail(createdBase.id, nextUrl);
      return;
    }

    let base = this.baseLayer;
    if (!base) {
      // Ensure a locked Base layer sits at the very bottom (order 0)
      this.layers = this.layers.map((l) => ({ ...l, order: l.order + 1 }));
      const baseId = genLayerId();
      base = {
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
          imageUrl: nextUrl,
          uploadedInputName: nextName,
        },
      };
      this.layers = [base, ...this.layers];
    } else {
      this.updateRasterSettings(base.id, {
        imageUrl: nextUrl,
        uploadedInputName: nextName,
      });
    }

    if (w !== this.canvasWidth || h !== this.canvasHeight) {
      this.canvasWidth = w;
      this.canvasHeight = h;
      this.boundingBox = { x: 0, y: 0, width: w, height: h, locked: false };
    }

    // Populate thumbnail immediately so Base Image never renders as an empty checkerboard
    this.setLayerThumbnail(base.id, nextUrl);
    this.queueLayerHydration(base.id, nextUrl, true);
  }

  setInpaintOriginalSource(
    source: {
      previewUrl: string;
      width: number;
      height: number;
      uploadedInputName: string | null;
    } | null,
    opts?: { preserveLayers?: boolean },
  ) {
    this.cleanInpaintInputImageName = null;
    this.clearPreparedInpaintOverride();
    this.clearAllResults();
    this.clearInpaintBaseHistory();
    this.inpaintSourceVersion += 1;

    if (!source) {
      this.setBaseLayerImage({
        previewUrl: null,
        uploadedInputName: null,
        markAsOriginal: true,
      });
      return;
    }

    generation.width = source.width;
    generation.height = source.height;
    this.setBaseLayerImage({
      previewUrl: source.previewUrl,
      uploadedInputName: source.uploadedInputName,
      width: source.width,
      height: source.height,
      preserveLayers: opts?.preserveLayers ?? (this.layers.length > 0 && this.canvasWidth === source.width && this.canvasHeight === source.height),
      markAsOriginal: true,
    });
  }

  /**
   * Hydrate the locked Base layer from the current input image without wiping
   * existing masks/regions/controlnets.
   */
  ensureBaseLayerFromCurrentInput(
    previewUrl: string,
    width: number,
    height: number,
    uploadedInputName: string | null,
  ) {
    const base = this.baseLayer;
    if (
      base &&
      base.rasterSettings?.imageUrl === previewUrl &&
      base.rasterSettings?.uploadedInputName === uploadedInputName &&
      this.canvasWidth === width &&
      this.canvasHeight === height
    ) {
      if (!this.layerThumbnails[base.id]) {
        this.setLayerThumbnail(base.id, previewUrl);
      }
      return;
    }
    this.setBaseLayerImage({
      previewUrl,
      uploadedInputName,
      width,
      height,
      preserveLayers: true,
      markAsOriginal: true,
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
    const outgoingPreview = this.preparedInpaintPreviewUrl ?? this.baseImageUrl;
    this.inpaintBaseHistory = [
      ...this.inpaintBaseHistory,
      {
        previewUrl: outgoingPreview,
        uploadedInputName: generation.inputImage,
        width: this.canvasWidth,
        height: this.canvasHeight,
        maskSnapshotUrl: null,
        owned: this.preparedInpaintPreviewUrl ? this.preparedInpaintOwned : false,
      },
    ];

    this.preparedInpaintPreviewUrl = source.previewUrl;
    this.preparedInpaintOwned = source.owned;
    generation.width = source.width;
    generation.height = source.height;
    this.setBaseLayerImage({
      previewUrl: source.previewUrl,
      uploadedInputName: source.uploadedInputName,
      width: source.width,
      height: source.height,
      preserveLayers: true,
      markAsOriginal: false,
    });
  }

  /**
   * Append a newly generated inpaint result to the ordered review queue so
   * batches and sequential runs NEVER overwrite previous unreviewed results.
   */
  enqueueInpaintResult(
    source:
      | Omit<InpaintResultCandidate, "id" | "createdAt">
      | {
          previewUrl: string;
          width: number;
          height: number;
          uploadedInputName: string | null;
          owned: boolean;
        },
  ): InpaintResultCandidate {
    const candidate: InpaintResultCandidate =
      "fullPreviewUrl" in source
        ? {
            ...source,
            id: genResultId(),
            createdAt: Date.now(),
          }
        : {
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

    this.resultQueue = [...this.resultQueue, candidate];
    // Auto-select only if user isn't currently inspecting another candidate
    if (!this.activeResultId || !this.resultQueue.some((r) => r.id === this.activeResultId)) {
      this.activeResultId = candidate.id;
      this.compareOriginal = false;
      this.maskEditedSinceResult = false;
    }
    return candidate;
  }

  /** Backwards-compatible alias — preserves existing queued candidates instead of overwriting. */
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
    this.enqueueInpaintResult(source);
  }

  selectInpaintResult(id: string | null) {
    if (id && !this.resultQueue.some((r) => r.id === id)) return;
    this.activeResultId = id;
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  selectNextInpaintResult() {
    if (this.resultQueue.length === 0) return;
    const idx = this.resultQueue.findIndex((r) => r.id === this.activeResultId);
    const nextIdx = idx < 0 ? 0 : (idx + 1) % this.resultQueue.length;
    this.selectInpaintResult(this.resultQueue[nextIdx].id);
  }

  selectPrevInpaintResult() {
    if (this.resultQueue.length === 0) return;
    const idx = this.resultQueue.findIndex((r) => r.id === this.activeResultId);
    const prevIdx =
      idx < 0
        ? this.resultQueue.length - 1
        : (idx - 1 + this.resultQueue.length) % this.resultQueue.length;
    this.selectInpaintResult(this.resultQueue[prevIdx].id);
  }

  /**
   * Accept the active (or specified) inpaint result as a transparent patch layer
   * (`"patch"`), a full raster layer (`"raster"`), or by replacing the locked
   * Base Image layer (`"replace_base"`, undoable via `undoInpaintBase()`).
   * Always preserves all masks, regions, ControlNet, and other layers.
   */
  acceptInpaintResult(
    mode: InpaintAcceptMode = this.preferredAcceptMode,
    candidateId?: string,
  ): string | null {
    const targetId = candidateId ?? this.activeResultId;
    const targetIdx = this.resultQueue.findIndex((r) => r.id === targetId);
    const target = targetIdx >= 0 ? this.resultQueue[targetIdx] : this.activePreviewResult;
    if (!target) return null;

    const removedIndex = this.resultQueue.findIndex((r) => r.id === target.id);
    this.preferredAcceptMode = mode;

    if (mode === "replace_base") {
      const prevUrl = this.preparedInpaintPreviewUrl ?? this.baseImageUrl;
      this.inpaintBaseHistory = [
        ...this.inpaintBaseHistory,
        {
          previewUrl: prevUrl,
          uploadedInputName: generation.inputImage,
          width: this.canvasWidth,
          height: this.canvasHeight,
          maskSnapshotUrl: null,
          owned: this.preparedInpaintPreviewUrl ? this.preparedInpaintOwned : false,
        },
      ];

      if (target.owned) {
        this.trackOwnedUrl(target.fullPreviewUrl);
        this.revokeCandidateUrls(target, target.fullPreviewUrl);
      }

      this.preparedInpaintPreviewUrl = target.fullPreviewUrl;
      this.preparedInpaintOwned = target.owned;
      this.setBaseLayerImage({
        previewUrl: target.fullPreviewUrl,
        uploadedInputName: target.fullUploadedName ?? null,
        width: target.width,
        height: target.height,
        preserveLayers: true,
        markAsOriginal: false,
      });

      if (!target.fullUploadedName && target.fullPreviewUrl) {
        const targetUrl = target.fullPreviewUrl;
        const isPartner = generation.isNovelAi || generation.isComfyPartner;
        void (async () => {
          try {
            const resp = await fetch(targetUrl);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const buf = await resp.arrayBuffer();
            const uploaded = await uploadImageBytes(
              new Uint8Array(buf),
              "inpaint_base.png",
              isPartner,
            );
            const currentBase = this.baseLayer;
            if (currentBase && currentBase.rasterSettings?.imageUrl === targetUrl) {
              generation.inputImage = uploaded.name;
              this.updateRasterSettings(currentBase.id, {
                uploadedInputName: uploaded.name,
              });
            }
          } catch (err) {
            console.error("Failed to upload replaced base image:", err);
            const { gallery } = await import("./gallery.svelte.js");
            gallery.showToast(locale.t("generation.error_upload_image"), "error");
          }
        })();
      }

      this.removeCandidateAndAdvance(target.id, removedIndex);
      return this.baseLayer?.id ?? null;
    }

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
    this.setLayerThumbnail(newId, chosenUrl);
    this.queueLayerHydration(newId, chosenUrl, true);
    this.removeCandidateAndAdvance(target.id, removedIndex);
    return newId;
  }

  private removeCandidateAndAdvance(removedId: string, removedIndex: number) {
    const nextQueue = this.resultQueue.filter((r) => r.id !== removedId);
    this.resultQueue = nextQueue;
    if (nextQueue.length === 0) {
      this.activeResultId = null;
    } else if (this.activeResultId === removedId) {
      const nextIdx = Math.min(Math.max(0, removedIndex), nextQueue.length - 1);
      this.activeResultId = nextQueue[nextIdx].id;
    }
    this.compareOriginal = false;
    this.maskEditedSinceResult = false;
  }

  /** Legacy alias kept for existing UI/keyboard callers. */
  applyInpaintResult() {
    this.acceptInpaintResult(this.preferredAcceptMode);
  }

  /** Keep the active candidate in the queue and move to the next one (or close preview if only 1). */
  deferInpaintResult() {
    if (this.resultQueue.length <= 1) {
      this.activeResultId = null;
      this.compareOriginal = false;
      this.maskEditedSinceResult = false;
      return;
    }
    this.selectNextInpaintResult();
  }

  /** Preview a specific candidate from the queue. */
  previewDeferredResult(id: string | null) {
    this.selectInpaintResult(id);
  }

  /** Discard a single candidate from the queue (never touches any layers). */
  discardInpaintResult(candidateId?: string) {
    const targetId = candidateId ?? this.activeResultId;
    if (!targetId) return;
    const idx = this.resultQueue.findIndex((r) => r.id === targetId);
    if (idx < 0) return;
    this.revokeCandidateUrls(this.resultQueue[idx]);
    this.removeCandidateAndAdvance(targetId, idx);
  }

  /** Discard only the current active candidate; keep layers and other candidates intact. */
  discardPendingResult() {
    this.discardInpaintResult(this.activeResultId ?? undefined);
  }

  removeDeferredResult(id: string) {
    this.discardInpaintResult(id);
  }

  /** Discard all unaccepted candidates in the queue; never touches any layers. */
  discardAllInpaintResults() {
    this.clearAllResults();
  }

  clearDeferredResults() {
    this.clearAllResults();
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
    return this.activePreviewResult !== null && !this.maskEditedSinceResult;
  }

  /**
   * Revert ONLY the Base Image back to the original source image without
   * clearing masks, regions, ControlNet, or any other user layers.
   */
  restoreOriginalInpaintSource() {
    const originalUrl = this.inpaintBaseHistory[0]?.previewUrl ?? this.referenceImageUrl;
    const originalName = this.originalInpaintInputImageName ?? this.inpaintBaseHistory[0]?.uploadedInputName ?? null;
    const originalW = this.originalInpaintWidth ?? this.inpaintBaseHistory[0]?.width ?? this.canvasWidth;
    const originalH = this.originalInpaintHeight ?? this.inpaintBaseHistory[0]?.height ?? this.canvasHeight;
    if (!originalUrl) {
      this.clearAllResults();
      this.clearPreparedInpaintOverride();
      this.clearInpaintBaseHistory();
      return;
    }
    this.cleanInpaintInputImageName = null;
    this.clearPreparedInpaintOverride();
    this.clearInpaintBaseHistory();
    generation.width = originalW;
    generation.height = originalH;
    this.setBaseLayerImage({
      previewUrl: originalUrl,
      uploadedInputName: originalName,
      width: originalW,
      height: originalH,
      preserveLayers: true,
      markAsOriginal: true,
    });
  }

  clearInpaintSession() {
    this.cleanInpaintInputImageName = null;
    this.clearMask();
    this.clearPreparedInpaintOverride();
    this.clearAllResults();
    this.clearInpaintBaseHistory();
    this.clearCachedLayerCanvases();
    this.inpaintSourceVersion += 1;
    this.originalInpaintInputImageName = null;
    this.originalInpaintWidth = null;
    this.originalInpaintHeight = null;
    this.referenceImageUrl = null;
    const base = this.baseLayer;
    if (base) {
      this.updateRasterSettings(base.id, {
        imageUrl: null,
        uploadedInputName: null,
      });
      this.clearLayerThumbnail(base.id);
    }
    void clearCanvasRecovery();
    this.recoverableDraft = null;
    this.pendingRecoveryRestore = false;
  }

  async refreshRecoverableDraft() {
    this.recoverableDraft = await peekCanvasRecoverySummary();
  }

  async dismissRecoverableDraft() {
    await clearCanvasRecovery();
    this.recoverableDraft = null;
    this.pendingRecoveryRestore = false;
  }

  requestRecoveryRestore() {
    this.pendingRecoveryRestore = true;
    this.isCanvasMode = true;
  }

  private clearInpaintBaseHistory() {
    for (const entry of this.inpaintBaseHistory) {
      if (entry.owned && entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    }
    this.inpaintBaseHistory = [];
  }

  /** Undo the most recent Base Image replacement without touching any other layers. */
  undoInpaintBase() {
    if (!this.inpaintBaseHistory.length) return;
    this.cleanInpaintInputImageName = null;

    const entry = this.inpaintBaseHistory[this.inpaintBaseHistory.length - 1];
    this.inpaintBaseHistory = this.inpaintBaseHistory.slice(0, -1);

    if (this.preparedInpaintOwned && this.preparedInpaintPreviewUrl) {
      this.revokeOwnedUrl(this.preparedInpaintPreviewUrl);
    }

    if (entry.previewUrl && entry.previewUrl === this.referenceImageUrl && this.inpaintBaseHistory.length === 0) {
      this.preparedInpaintPreviewUrl = null;
      this.preparedInpaintOwned = false;
    } else {
      this.preparedInpaintPreviewUrl = entry.previewUrl;
      this.preparedInpaintOwned = entry.owned;
    }

    generation.width = entry.width;
    generation.height = entry.height;
    this.setBaseLayerImage({
      previewUrl: entry.previewUrl,
      uploadedInputName: entry.uploadedInputName,
      width: entry.width,
      height: entry.height,
      preserveLayers: true,
      markAsOriginal: false,
    });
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

  /** True ONLY when there is an actual staged image or base override to clear — never for a normal Base Image. */
  get hasResettableInpaintSource(): boolean {
    return (
      generation.mode === "inpainting" &&
      (Boolean(this.preparedInpaintPreviewUrl) ||
        this.inpaintBaseHistory.length > 0 ||
        this.stagingImages.length > 0)
    );
  }

  get resettableInpaintPreviewImage(): string | null {
    if (generation.mode === "inpainting") {
      return this.preparedInpaintPreviewUrl ?? this.baseImageUrl;
    }
    return this.currentStagingImage;
  }

  /** Clear ONLY staged/queued generated items — NEVER wipes user layers or masks. */
  clearPreparedInputs() {
    this.clearStaging();
    this.clearAllResults();
  }

  dismissPreparedInput() {
    if (generation.mode === "inpainting" && this.preparedInpaintPreviewUrl) {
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

    const unlockedMasks = this.layers.filter((l) => l.type === "mask" && !l.locked);
    if (!this._stageRef) {
      for (const layerMeta of unlockedMasks) {
        this.deleteCachedLayerCanvas(layerMeta.id);
        this.clearLayerThumbnail(layerMeta.id);
      }
      return;
    }
    const stageLayers = this._stageRef.getLayers?.() ?? [];
    const nonEmptyIds: string[] = [];
    const targets: { id: string; layer: any }[] = [];
    for (const layerMeta of unlockedMasks) {
      const layer = stageLayers.find((l: any) => l.id?.() === layerMeta.id);
      if (!layer) {
        this.deleteCachedLayerCanvas(layerMeta.id);
        continue;
      }
      if ((layer.getChildren?.().length ?? 0) > 0) {
        nonEmptyIds.push(layerMeta.id);
      }
      targets.push({ id: layerMeta.id, layer });
    }
    if (nonEmptyIds.length > 0) {
      canvasHistory.snapshotLayers(nonEmptyIds);
    }
    for (const { id, layer } of targets) {
      layer.destroyChildren?.();
      layer.batchDraw?.();
      this.clearLayerThumbnail(id);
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

    canvasHistory.snapshotLayers([sourceLayerMeta.id, maskLayerMeta.id]);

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
    this.clearLayerThumbnail(sourceLayerMeta.id);
    this._thumbRefresher?.(maskLayerMeta.id);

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

  /**
   * Non-destructively insert an image as a new unlocked raster layer right
   * above the topmost existing raster layer (preserving Base Image and all
   * masks, regions, and ControlNet overlays).
   */
  addRasterLayerFromImage(
    url: string,
    opts?: { name?: string; owned?: boolean },
  ): string {
    if (opts?.owned) this.trackOwnedUrl(url);

    const existingRasters = this.layers.filter((l) => l.type === "raster");
    const maxRasterOrder = existingRasters.reduce((m, l) => Math.max(m, l.order), -1);
    const insertOrder = maxRasterOrder + 1;

    this.layers = this.layers.map((l) =>
      l.order >= insertOrder ? { ...l, order: l.order + 1 } : l,
    );

    const layerCount =
      this.layers.filter((l) => l.type === "raster" && !l.rasterSettings?.isBase).length + 1;
    const newId = genLayerId();
    const newLayer: CanvasLayer = {
      id: newId,
      name: opts?.name ?? locale.t("canvas.session.layer_name", { n: String(layerCount) }),
      type: "raster",
      visible: true,
      opacity: 1,
      locked: false,
      order: insertOrder,
      rasterSettings: {
        blendMode: "source-over",
        isBase: false,
        origin: "import",
        imageUrl: url,
        uploadedInputName: null,
      },
    };

    this.layers = [...this.layers, newLayer];
    this.setLayerThumbnail(newId, url);
    this.queueLayerHydration(newId, url, true);
    return newId;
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

    const sameType = this.layers
      .filter((l) => l.type === target.type && !l.rasterSettings?.isBase)
      .sort((a, b) => a.order - b.order);
    const idx = sameType.findIndex((l) => l.id === id);
    if (idx < 0) return;

    const swapIdx = direction === "up" ? idx + 1 : idx - 1;
    if (swapIdx < 0 || swapIdx >= sameType.length) return;

    const partner = sameType[swapIdx];
    const targetOrder = target.order;
    const partnerOrder = partner.order;

    this.layers = this.layers.map((l) => {
      if (l.id === target.id) return { ...l, order: partnerOrder };
      if (l.id === partner.id) return { ...l, order: targetOrder };
      return l;
    });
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

  requestZoomToFit() {
    this.fitRequestCount += 1;
  }

  // Canvas init — creates locked Base raster layer + initial Mask layer
  initCanvas(
    width: number,
    height: number,
    baseSource?: { previewUrl: string; uploadedInputName: string | null },
  ) {
    this.clearSam3();
    this.clearCachedLayerCanvases();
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
      this.setLayerThumbnail(baseId, resolvedUrl);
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

    if (!uploadToComfy) {
      return true;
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

    this.persistedMaskPreviewUrl = exportCanvas.toDataURL("image/png");
    const result = await this.exportLayerAsImage(exportCanvas, "canvas_mask.png");
    generation.maskImage = result.name;
    exportCanvas.width = 0;
    exportCanvas.height = 0;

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
