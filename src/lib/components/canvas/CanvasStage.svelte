<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import Konva from "konva";
  import { generation } from "../../stores/generation.svelte.js";
  import {
    canvas,
    defaultControlNetSettings,
    defaultMaskSettings,
    defaultRasterSettings,
    defaultRegionSettings,
    type CanvasLayer,
    type LayerDuplicateRequest,
    type LayerHydrationRequest,
    type LayerMergeRequest,
  } from "../../stores/canvas.svelte.js";
  import { canvasHistory } from "../../stores/canvasHistory.svelte.js";
  import { gallery } from "../../stores/gallery.svelte.js";
  import { locale } from "../../stores/locale.svelte.js";
  import { progress } from "../../stores/progress.svelte.js";
  import { shortcuts } from "../../stores/shortcuts.svelte.js";
  import { uploadImageBytes } from "../../utils/api.js";
  import { isTypingTarget } from "../../utils/shortcuts.js";
  import {
    computeMaskBoundsFromAlpha,
    expandMaskBounds,
    extractAlphaFromCanvas,
    planMaskedCrop,
    releaseCanvas,
    yieldToMainThread,
    type CropPlan,
  } from "../../utils/inpaintCrop.js";
  import { isTauri } from "../../utils/ipc.js";
  import { decodeSam3MaskToAlphaCanvas, tintAlphaMaskCanvas } from "../../utils/sam3.js";
  import {
    loadCanvasRecovery,
    saveCanvasRecovery,
    type CanvasRecoveryRecord,
  } from "../../utils/workspaceRecovery.js";
  import ColorTooltip from "../ui/ColorTooltip.svelte";

  let { onUserEdit = undefined }: { onUserEdit?: () => void } = $props();

  const isTauriLinux = isTauri && /linux/i.test(navigator.platform || navigator.userAgent);

  // Hide editable mask/region overlays while a finished result is being previewed
  // (unless Compare is toggled or user started painting again).
  const hideInpaintMask = $derived(canvas.shouldHideInpaintMask);

  let containerEl: HTMLDivElement | undefined = $state();
  let stage: Konva.Stage | null = null;

  // Tooltip state
  let tooltipVisible = $state(false);
  let tooltipColor = $state("#000000");
  let tooltipPos = $state({ x: 0, y: 0 });
  let tooltipRaf: number | null = null;

  // Konva layers keyed by canvas layer ID
  let konvaLayers = new Map<string, Konva.Layer>();
  let clippedDims = { w: 0, h: 0 };

  function mapBlendModeToCss(blendMode: string | undefined): string {
    switch (blendMode) {
      case "multiply":
      case "screen":
      case "overlay":
      case "soft-light":
      case "darken":
      case "lighten":
      case "color":
        return blendMode;
      default:
        return "normal";
    }
  }

  /**
   * Apply layer opacity and blend mode directly to the Konva layer's DOM canvas.
   * Keeping Konva's internal layer opacity at 1 lets overlapping mask/region
   * strokes composite solidly with zero dark blotches, and lets eraser strokes
   * (`destination-out`) punch cleanly through the layer.
   */
  function applyLayerCanvasStyle(kLayer: Konva.Layer, layer: (typeof canvas.layers)[number]) {
    const el = (kLayer.getCanvas() as unknown as { _canvas?: HTMLCanvasElement })?._canvas;
    if (!el) return;
    el.style.opacity = String(layer.opacity);
    el.style.mixBlendMode =
      layer.type === "raster" ? mapBlendModeToCss(layer.rasterSettings?.blendMode) : "normal";
  }

  function withCompositedLayerOpacities<T>(fn: () => T): T {
    const restore: Array<{ kLayer: Konva.Layer; prev: number }> = [];
    for (const layer of canvas.layers) {
      const kLayer = konvaLayers.get(layer.id);
      if (!kLayer || layer.opacity === 1) continue;
      restore.push({ kLayer, prev: kLayer.opacity() });
      kLayer.opacity(layer.opacity);
    }
    try {
      return fn();
    } finally {
      for (const entry of restore) {
        entry.kLayer.opacity(entry.prev);
      }
    }
  }
  // Background layer (checkerboard)
  let bgLayer: Konva.Layer | null = null;
  let checkerRect: Konva.Rect | null = null;
  let borderRect: Konva.Rect | null = null;
  let checkerPatternCanvas: HTMLCanvasElement | null = null;
  // Pending result preview layer (sits above raster layers, below overlays)
  let pendingResultLayer: Konva.Layer | null = null;
  let pendingResultNode: Konva.Image | null = null;
  let lastPendingResultSource: string | null = null;
  // Persisted mask preview layer (legacy external preview)
  let persistedMaskLayer: Konva.Layer | null = null;
  let persistedMaskNode: Konva.Image | null = null;
  let lastMaskSource: string | null = null;
  // SAM3 preview mask layer
  let sam3OverlayLayer: Konva.Layer | null = null;
  let sam3MaskNode: Konva.Image | null = null;
  let sam3MaskSeq = 0;
  let sam3PointsGroup: Konva.Group | null = null;
  // UI overlay layer (brush cursor, SAM3 points, Neo-Forge crop box)
  let uiLayer: Konva.Layer | null = null;
  let cropBoxGroup: Konva.Group | null = null;
  let activeCropPlan: CropPlan | null = null;

  // Drawing state (not reactive — performance-critical)
  let isDrawing = false;
  let isPanning = false;
  let isSpacePanning = false;
  let panHoldKey: string | null = null;
  let currentLine: Konva.Line | null = null;
  let strokePoints: number[] = [];
  let strokeDrawRaf: number | null = null;
  let activeStrokeTool: "brush" | "eraser" | null = null;
  let lastPointerPos: { x: number; y: number } | null = null;
  let brushCursor: Konva.Circle | null = null;
  let uiCursorRaf: number | null = null;
  let pendingCursorScreen: { x: number; y: number; r: number; stroke: string; show: boolean } | null = null;
  let lastCursorStoreUpdate = 0;

  // Rectangle tool state
  let isDrawingRect = false;
  let rectStartPos: { x: number; y: number } | null = null;
  let rectPreview: Konva.Rect | null = null;
  let isMovingLayer = false;
  let moveStartPos: { x: number; y: number } | null = null;
  let moveNodeStarts: Array<{ node: Konva.Node; x: number; y: number }> = [];
  let viewportRaf: number | null = null;

  // Lasso tool state
  let isLasso = false;
  let lassoPoints: number[] = [];
  let lassoPreviewLine: Konva.Line | null = null;

  // Alt-held quick eyedropper
  let isAltEyedropper = false;

  // Per-layer thumbnail regeneration (debounced per layer id)
  let thumbTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let thumbInitialized = new Set<string>();
  let cropBoxTimer: ReturnType<typeof setTimeout> | null = null;

  let containerW = 0;
  let containerH = 0;

  // Workspace recovery autosave state
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let recoveryDirty = false;
  let recoverySeq = 0;

  onMount(() => {
    if (!containerEl) return;
    initStage();
    const observer = new ResizeObserver(handleResize);
    observer.observe(containerEl);
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && recoveryDirty) {
        void saveRecoveryNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  onDestroy(() => {
    if (tooltipRaf !== null) {
      cancelAnimationFrame(tooltipRaf);
    }
    if (strokeDrawRaf !== null) {
      cancelAnimationFrame(strokeDrawRaf);
      strokeDrawRaf = null;
    }
    if (uiCursorRaf !== null) {
      cancelAnimationFrame(uiCursorRaf);
      uiCursorRaf = null;
    }
    if (cropBoxTimer !== null) {
      clearTimeout(cropBoxTimer);
      cropBoxTimer = null;
    }
    if (recoveryTimer !== null) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
    canvas.isPointerOverStage = false;
    if (viewportRaf !== null) {
      cancelAnimationFrame(viewportRaf);
      viewportRaf = null;
    }
    for (const timer of thumbTimers.values()) {
      clearTimeout(timer);
    }
    thumbTimers.clear();
    canvasHistory.setOnRestored(null);
    canvas.setSam3Handlers(null, null);
    canvas.setThumbRefresher(null);
    if (stage) {
      if (canvas.canvasWidth > 0 && canvas.canvasHeight > 0) {
        for (const [id, kLayer] of konvaLayers) {
          if (kLayer.getChildren().length === 0) continue;
          const exported = getLayerCanvas(id);
          if (exported) {
            canvas.cacheLayerCanvas(id, exported);
          }
        }
      }
      stage.destroy();
      stage = null;
      konvaLayers.clear();
    }
  });

  function scheduleViewportApply() {
    if (viewportRaf !== null) return;
    viewportRaf = requestAnimationFrame(() => {
      viewportRaf = null;
      applyViewport();
    });
  }

  function updateTooltip() {
    tooltipRaf = null;
    if (
      !stage ||
      canvas.activeTool !== "eyedropper" ||
      isDrawing ||
      isPanning ||
      isDrawingRect ||
      isMovingLayer
    ) {
      tooltipVisible = false;
      return;
    }

    const pointerPos = stage.getPointerPosition();
    if (!pointerPos) {
      tooltipVisible = false;
      return;
    }

    const compositeCanvas = withCompositedLayerOpacities(() => stage!.toCanvas({ pixelRatio: 1 }));
    const ctx = compositeCanvas.getContext("2d")!;
    const pixel = ctx.getImageData(Math.round(pointerPos.x), Math.round(pointerPos.y), 1, 1).data;
    compositeCanvas.width = 0;
    compositeCanvas.height = 0;

    if (pixel[3] > 0) {
      const hex = `#${pixel[0].toString(16).padStart(2, "0")}${pixel[1].toString(16).padStart(2, "0")}${pixel[2].toString(16).padStart(2, "0")}`;
      tooltipColor = hex;
      const maxX = Math.max(4, containerW - 180);
      const maxY = Math.max(4, containerH - 42);
      tooltipPos = {
        x: Math.max(4, Math.min(maxX, pointerPos.x + 15)),
        y: Math.max(4, Math.min(maxY, pointerPos.y + 15)),
      };
      tooltipVisible = true;
    } else {
      tooltipVisible = false;
    }
  }

  function initStage() {
    if (!containerEl) return;

    // On Linux Tauri WebKitGTK (DMABUF disabled), HiDPI Konva backing stores
    // multiply software-composited SHM cost by 4x across every layer.
    if (isTauriLinux) {
      Konva.pixelRatio = 1;
    }

    const rect = containerEl.getBoundingClientRect();
    containerW = rect.width;
    containerH = rect.height;

    stage = new Konva.Stage({
      container: containerEl,
      width: containerW,
      height: containerH,
    });

    canvas.setStageRef(stage);

    bgLayer = new Konva.Layer({ listening: false });
    stage.add(bgLayer);
    drawCheckerboard();

    pendingResultLayer = new Konva.Layer({ listening: false });
    stage.add(pendingResultLayer);

    persistedMaskLayer = new Konva.Layer({ listening: false });
    stage.add(persistedMaskLayer);
    updatePersistedMaskOverlay(canvas.persistedMaskPreviewUrl);

    syncKonvaLayers();

    sam3OverlayLayer = new Konva.Layer({ listening: false });
    stage.add(sam3OverlayLayer);

    uiLayer = new Konva.Layer({ listening: false });
    stage.add(uiLayer);

    cropBoxGroup = new Konva.Group({ listening: false });
    uiLayer.add(cropBoxGroup);

    sam3PointsGroup = new Konva.Group({ listening: false });
    uiLayer.add(sam3PointsGroup);

    canvas.setSam3Handlers(getSam3SourceCanvas, applySam3MaskCanvas);
    canvas.setThumbRefresher(scheduleThumbRefresh);

    brushCursor = new Konva.Circle({
      radius: canvas.brushSettings.size / 2,
      stroke: "#ffffff",
      strokeWidth: 1.5,
      dash: [4, 4],
      visible: false,
      listening: false,
    });
    uiLayer.add(brushCursor);

    canvasHistory.clear();
    canvasHistory.setRefs(konvaLayers, canvas.canvasWidth, canvas.canvasHeight);
    canvasHistory.setOnRestored((layerIds) => {
      for (const id of layerIds) scheduleThumbRefresh(id);
      refreshCropBoxOverlay();
      scheduleCanvasRecovery();
    });

    const cachedCanvases = canvas.consumeCachedLayerCanvases();
    for (const [id, imgCanvas] of cachedCanvases) {
      const kLayer = konvaLayers.get(id);
      if (!kLayer) {
        imgCanvas.width = 0;
        imgCanvas.height = 0;
        continue;
      }
      kLayer.add(
        new Konva.Image({
          image: imgCanvas,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
        }),
      );
      kLayer.batchDraw();
      scheduleThumbRefresh(id);
    }

    applyViewport();
    canvas.zoomToFit(containerW, containerH);
    applyViewport();

    stage.on("mousedown touchstart", handlePointerDown);
    stage.on("mousemove touchmove", handlePointerMove);
    stage.on("mouseup touchend", handlePointerUp);
    stage.on("mouseenter", handlePointerEnter);
    stage.on("mouseleave", handlePointerLeave);
    stage.on("wheel", handleWheel);
    stage.on("contextmenu", (e) => e.evt.preventDefault());

    reorderStageLayers();
    updatePendingResultImage(
      !canvas.compareOriginal ? canvas.pendingResultPreviewUrl : null,
    );
    const pendingHydrations = canvas.consumeLayerHydrations();
    const baseLayer = canvas.baseLayer;
    const hasPendingBaseHydration = Boolean(
      baseLayer && pendingHydrations.some((r) => r.layerId === baseLayer.id),
    );
    if (
      baseLayer &&
      canvas.baseImageUrl &&
      !hasPendingBaseHydration &&
      (konvaLayers.get(baseLayer.id)?.getChildren().length ?? 0) === 0
    ) {
      pendingHydrations.push({
        layerId: baseLayer.id,
        url: canvas.baseImageUrl,
        replace: true,
      });
    }
    void processHydrationQueue(pendingHydrations);
    void processDuplicateQueue(canvas.consumeLayerDuplicates());
    void processMergeQueue(canvas.consumeLayerMerges());
    refreshCropBoxOverlay();
  }

  function reorderStageLayers() {
    if (!stage) return;

    bgLayer?.moveToBottom();

    const sorted = [...canvas.layers].sort((a, b) => a.order - b.order);
    const rasters = sorted.filter((l) => l.type === "raster");
    const controlnets = sorted.filter((l) => l.type === "controlnet");
    const regions = sorted.filter((l) => l.type === "region");
    const masks = sorted.filter((l) => l.type === "mask");

    for (const layer of rasters) {
      konvaLayers.get(layer.id)?.moveToTop();
    }

    pendingResultLayer?.moveToTop();

    for (const layer of controlnets) {
      konvaLayers.get(layer.id)?.moveToTop();
    }
    for (const layer of regions) {
      konvaLayers.get(layer.id)?.moveToTop();
    }
    for (const layer of masks) {
      konvaLayers.get(layer.id)?.moveToTop();
    }

    persistedMaskLayer?.moveToTop();
    sam3OverlayLayer?.moveToTop();
    uiLayer?.moveToTop();
  }

  function updatePendingResultImage(url: string | null) {
    if (!pendingResultLayer) return;

    if (!url) {
      lastPendingResultSource = null;
      if (pendingResultNode) {
        pendingResultNode.destroy();
        pendingResultNode = null;
      }
      pendingResultLayer.batchDraw();
      return;
    }

    lastPendingResultSource = url;
    const img = new Image();
    img.onload = () => {
      if (!pendingResultLayer || lastPendingResultSource !== url) return;
      if (!pendingResultNode) {
        pendingResultNode = new Konva.Image({
          image: img,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
          opacity: canvas.previewOpacity,
        });
        pendingResultLayer.add(pendingResultNode);
      } else {
        pendingResultNode.image(img);
        pendingResultNode.x(0);
        pendingResultNode.y(0);
        pendingResultNode.width(canvas.canvasWidth);
        pendingResultNode.height(canvas.canvasHeight);
        pendingResultNode.opacity(canvas.previewOpacity);
      }
      reorderStageLayers();
      pendingResultLayer.batchDraw();
    };
    img.onerror = () => {
      if (!pendingResultLayer || lastPendingResultSource !== url) return;
      if (pendingResultNode) {
        pendingResultNode.destroy();
        pendingResultNode = null;
        pendingResultLayer.batchDraw();
      }
    };
    img.src = url;
  }

  function parseHexColor(hex: string): { r: number; g: number; b: number } {
    const clean = hex.replace("#", "");
    const value =
      clean.length === 3
        ? clean
            .split("")
            .map((ch) => ch + ch)
            .join("")
        : clean;
    const num = Number.parseInt(value, 16);
    if (!Number.isFinite(num)) return { r: 255, g: 51, b: 51 };
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
    };
  }

  function updatePersistedMaskOverlay(url: string | null) {
    if (!persistedMaskLayer) return;

    if (!url || !canvas.maskOverlayVisible) {
      lastMaskSource = null;
      if (persistedMaskNode) {
        persistedMaskNode.destroy();
        persistedMaskNode = null;
      }
      persistedMaskLayer.batchDraw();
      return;
    }

    lastMaskSource = url;
    const img = new Image();
    img.onload = () => {
      if (!persistedMaskLayer || lastMaskSource !== url) return;

      const overlayCanvas = document.createElement("canvas");
      overlayCanvas.width = img.naturalWidth;
      overlayCanvas.height = img.naturalHeight;
      const ctx = overlayCanvas.getContext("2d");
      if (!ctx) return;

      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, overlayCanvas.width, overlayCanvas.height);
      const pixels = data.data;
      const color = parseHexColor(canvas.maskOverlayColor);
      const baseAlpha = Math.max(0, Math.min(1, canvas.maskOverlayOpacity));

      for (let i = 0; i < pixels.length; i += 4) {
        const maskValue = pixels[i];
        if (maskValue > 8) {
          pixels[i] = color.r;
          pixels[i + 1] = color.g;
          pixels[i + 2] = color.b;
          pixels[i + 3] = Math.round(maskValue * baseAlpha);
        } else {
          pixels[i + 3] = 0;
        }
      }
      ctx.putImageData(data, 0, 0);

      if (!persistedMaskNode) {
        persistedMaskNode = new Konva.Image({
          image: overlayCanvas,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
        });
        persistedMaskLayer.add(persistedMaskNode);
      } else {
        const prevImg = persistedMaskNode.image();
        if (prevImg instanceof HTMLCanvasElement && prevImg !== overlayCanvas) {
          prevImg.width = 0;
          prevImg.height = 0;
        }
        persistedMaskNode.image(overlayCanvas);
        persistedMaskNode.x(0);
        persistedMaskNode.y(0);
        persistedMaskNode.width(canvas.canvasWidth);
        persistedMaskNode.height(canvas.canvasHeight);
      }

      reorderStageLayers();
      persistedMaskLayer.batchDraw();
    };
    img.onerror = () => {
      if (!persistedMaskLayer || lastMaskSource !== url) return;
      if (persistedMaskNode) {
        persistedMaskNode.destroy();
        persistedMaskNode = null;
        persistedMaskLayer.batchDraw();
      }
    };
    img.src = url;
  }

  function handleResize() {
    if (!containerEl || !stage) return;
    const rect = containerEl.getBoundingClientRect();
    containerW = rect.width;
    containerH = rect.height;
    stage.width(containerW);
    stage.height(containerH);
    scheduleViewportApply();
  }

  function drawCheckerboard() {
    if (!bgLayer) return;
    bgLayer.destroyChildren();

    if (!checkerPatternCanvas) {
      const tileSize = 16;
      const pattern = document.createElement("canvas");
      pattern.width = tileSize * 2;
      pattern.height = tileSize * 2;
      const ctx = pattern.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#1a1a1a";
        ctx.fillRect(0, 0, pattern.width, pattern.height);
        ctx.fillStyle = "#2a2a2a";
        ctx.fillRect(tileSize, 0, tileSize, tileSize);
        ctx.fillRect(0, tileSize, tileSize, tileSize);
      }
      checkerPatternCanvas = pattern;
    }

    if (canvas.showCheckerboard && checkerPatternCanvas) {
      checkerRect = new Konva.Rect({
        x: 0,
        y: 0,
        width: canvas.canvasWidth,
        height: canvas.canvasHeight,
        fillPatternImage: checkerPatternCanvas as unknown as HTMLImageElement,
        fillPatternRepeat: "repeat",
        listening: false,
      });
      bgLayer.add(checkerRect);
    }

    borderRect = new Konva.Rect({
      x: 0,
      y: 0,
      width: canvas.canvasWidth,
      height: canvas.canvasHeight,
      stroke: "#555",
      strokeWidth: 1 / canvas.viewport.zoom,
      listening: false,
    });
    bgLayer.add(borderRect);

    bgLayer.batchDraw();
  }

  function syncKonvaLayers(): boolean {
    if (!stage) return false;

    const sorted = [...canvas.layers].sort((a, b) => a.order - b.order);
    const dimsChanged =
      clippedDims.w !== canvas.canvasWidth || clippedDims.h !== canvas.canvasHeight;
    let structureChanged = dimsChanged;

    for (const layer of sorted) {
      const isOverlayType = layer.type === "mask" || layer.type === "region";
      const effectiveVisible = layer.visible && !(isOverlayType && hideInpaintMask);
      if (!konvaLayers.has(layer.id)) {
        const kLayer = new Konva.Layer({
          id: layer.id,
          opacity: 1,
          visible: effectiveVisible,
          listening: false,
        });
        kLayer.clip({
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
        });
        stage.add(kLayer);
        applyLayerCanvasStyle(kLayer, layer);
        konvaLayers.set(layer.id, kLayer);
        structureChanged = true;
      } else {
        const kLayer = konvaLayers.get(layer.id)!;
        if (kLayer.opacity() !== 1) kLayer.opacity(1);
        kLayer.visible(effectiveVisible);
        applyLayerCanvasStyle(kLayer, layer);
        if (dimsChanged) {
          kLayer.clip({
            x: 0,
            y: 0,
            width: canvas.canvasWidth,
            height: canvas.canvasHeight,
          });
        }
      }
    }

    for (const [id, kLayer] of konvaLayers) {
      if (!canvas.layers.find((l) => l.id === id)) {
        kLayer.destroy();
        konvaLayers.delete(id);
        structureChanged = true;
      }
    }

    if (dimsChanged) {
      clippedDims = { w: canvas.canvasWidth, h: canvas.canvasHeight };
    }

    if (structureChanged) {
      reorderStageLayers();
    }
    return structureChanged;
  }

  function applyViewport() {
    if (!stage) return;
    const { zoom, panX, panY } = canvas.viewport;

    if (borderRect) {
      borderRect.strokeWidth(1 / zoom);
    }

    const layers = [
      bgLayer,
      pendingResultLayer,
      persistedMaskLayer,
      ...konvaLayers.values(),
      sam3OverlayLayer,
    ];
    for (const layer of layers) {
      if (!layer) continue;
      layer.scaleX(zoom);
      layer.scaleY(zoom);
      layer.x(panX);
      layer.y(panY);
    }

    renderSam3Points();
    renderCropBoxGroup();
    stage.batchDraw();
  }

  function getCanvasPos(
    e: Konva.KonvaEventObject<MouseEvent | TouchEvent>,
  ): { x: number; y: number } | null {
    if (!stage) return null;
    const pointerPos = stage.getPointerPosition();
    if (!pointerPos) return null;

    const { zoom, panX, panY } = canvas.viewport;
    return {
      x: (pointerPos.x - panX) / zoom,
      y: (pointerPos.y - panY) / zoom,
    };
  }

  function getActiveKonvaLayer(): Konva.Layer | null {
    if (!canvas.activeLayerId) return null;
    return konvaLayers.get(canvas.activeLayerId) ?? null;
  }

  function isInpaintingMode(): boolean {
    return generation.mode === "inpainting";
  }

  function getDrawingTargetLayer(): {
    layer: (typeof canvas.layers)[number];
    kLayer: Konva.Layer;
  } | null {
    const layer = canvas.activeLayer;
    if (!layer || layer.locked || !layer.visible) return null;

    const kLayer = getActiveKonvaLayer();
    if (!kLayer) return null;

    return { layer, kLayer };
  }

  function getDrawStyleForLayer(layer: (typeof canvas.layers)[number]): {
    color: string;
    opacity: number;
  } {
    if (layer.type === "mask") {
      return {
        color: layer.maskSettings?.color ?? canvas.maskOverlayColor,
        opacity: 1,
      };
    }
    if (layer.type === "region") {
      return {
        color: layer.regionSettings?.color ?? "#f59e0b",
        opacity: 1,
      };
    }
    return {
      color: canvas.foregroundColor,
      opacity: canvas.brushSettings.opacity,
    };
  }

  async function autoCommitMaskIfNeeded() {
    if (generation.mode !== "inpainting") return;
    const layer = canvas.activeLayer;
    if (layer?.type !== "mask") return;
    // Fast check: avoid exporting 4M-pixel offscreen canvases on every brush stroke.
    // Actual mask pixels are extracted lazily when Generate is clicked.
    let hasNodes = false;
    for (const meta of canvas.layers) {
      if (meta.type !== "mask" || !meta.visible || !(meta.maskSettings?.enabled ?? true)) continue;
      const kLayer = konvaLayers.get(meta.id);
      if (kLayer && kLayer.getChildren().length > 0) {
        hasNodes = true;
        break;
      }
    }
    if (!hasNodes) {
      generation.maskImage = null;
      canvas.setPersistedMaskPreview(null);
    }
  }

  function refreshLayerThumbnail(id: string) {
    const kLayer = konvaLayers.get(id);
    if (!kLayer) return;

    const w = canvas.canvasWidth;
    const h = canvas.canvasHeight;
    const maxDim = Math.max(w, h);
    if (maxDim <= 0) return;

    const origScale = kLayer.scaleX();
    const origX = kLayer.x();
    const origY = kLayer.y();
    const origOpacity = kLayer.opacity();
    const origVisible = kLayer.visible();
    kLayer.scaleX(1);
    kLayer.scaleY(1);
    kLayer.x(0);
    kLayer.y(0);
    kLayer.opacity(1);
    kLayer.visible(true);

    let url: string | null = null;
    try {
      url = kLayer.toDataURL({
        pixelRatio: 64 / maxDim,
        width: w,
        height: h,
        x: 0,
        y: 0,
      });
    } catch (error) {
      console.error("Failed to generate layer thumbnail:", error);
    } finally {
      kLayer.scaleX(origScale);
      kLayer.scaleY(origScale);
      kLayer.x(origX);
      kLayer.y(origY);
      kLayer.opacity(origOpacity);
      kLayer.visible(origVisible);
    }

    if (url) canvas.setLayerThumbnail(id, url);
  }

  function scheduleThumbRefresh(id: string) {
    const existing = thumbTimers.get(id);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      thumbTimers.delete(id);
      refreshLayerThumbnail(id);
    }, 150);
    thumbTimers.set(id, timer);
  }

  function loadImageEl(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function convertMaskImageToTintedCanvas(
    img: HTMLImageElement,
    hexColor: string,
    targetW: number,
    targetH: number,
  ): HTMLCanvasElement {
    const tmp = document.createElement("canvas");
    tmp.width = targetW;
    tmp.height = targetH;
    const ctx = tmp.getContext("2d")!;
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const px = imgData.data;

    let hasAlpha = false;
    for (let i = 3; i < px.length; i += 4) {
      if (px[i] < 250) {
        hasAlpha = true;
        break;
      }
    }

    const color = parseHexColor(hexColor);
    for (let i = 0; i < px.length; i += 4) {
      const strength = hasAlpha
        ? px[i + 3]
        : Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
      if (strength >= 16) {
        px[i] = color.r;
        px[i + 1] = color.g;
        px[i + 2] = color.b;
        px[i + 3] = 255;
      } else {
        px[i + 3] = 0;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return tmp;
  }

  async function processHydrationQueue(requests: LayerHydrationRequest[]) {
    if (!stage || requests.length === 0) return;
    syncKonvaLayers();

    for (const req of requests) {
      const kLayer = konvaLayers.get(req.layerId);
      if (!kLayer) continue;

      let img: HTMLImageElement;
      try {
        img = await loadImageEl(req.url);
      } catch (err) {
        console.warn("Failed to hydrate layer image:", req.layerId, err);
        continue;
      }

      if (!stage || konvaLayers.get(req.layerId) !== kLayer) continue;
      if (req.replace) {
        kLayer.destroyChildren();
      }

      const imageSource: HTMLImageElement | HTMLCanvasElement = req.tintAsMaskColor
        ? convertMaskImageToTintedCanvas(
            img,
            req.tintAsMaskColor,
            canvas.canvasWidth,
            canvas.canvasHeight,
          )
        : img;

      const kImage = new Konva.Image({
        image: imageSource,
        x: 0,
        y: 0,
        width: canvas.canvasWidth,
        height: canvas.canvasHeight,
        listening: false,
      });
      kLayer.add(kImage);
      kLayer.batchDraw();
      scheduleThumbRefresh(req.layerId);
    }

    refreshCropBoxOverlay();
  }

  async function processDuplicateQueue(requests: LayerDuplicateRequest[]) {
    if (!stage || requests.length === 0) return;
    syncKonvaLayers();

    for (const req of requests) {
      const sourceCanvas = getLayerCanvas(req.sourceId);
      const targetLayer = konvaLayers.get(req.targetId);
      if (!sourceCanvas || !targetLayer) continue;

      targetLayer.destroyChildren();
      targetLayer.add(
        new Konva.Image({
          image: sourceCanvas,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
        }),
      );
      targetLayer.batchDraw();
      scheduleThumbRefresh(req.targetId);
    }

    refreshCropBoxOverlay();
  }

  async function processMergeQueue(requests: LayerMergeRequest[]) {
    if (!stage || requests.length === 0) return;
    syncKonvaLayers();

    for (const req of requests) {
      const sourceMeta = canvas.layers.find((l) => l.id === req.sourceId);
      const targetMeta = canvas.layers.find((l) => l.id === req.targetId);
      const sourceCanvas = getLayerCanvas(req.sourceId);
      const targetCanvas = getLayerCanvas(req.targetId);
      const targetKLayer = konvaLayers.get(req.targetId);

      if (!sourceMeta || !targetMeta || !sourceCanvas || !targetCanvas || !targetKLayer) {
        continue;
      }

      canvasHistory.snapshot(req.targetId);

      const merged = document.createElement("canvas");
      merged.width = canvas.canvasWidth;
      merged.height = canvas.canvasHeight;
      const ctx = merged.getContext("2d")!;
      ctx.drawImage(targetCanvas, 0, 0);
      ctx.globalAlpha = sourceMeta.opacity;
      ctx.globalCompositeOperation =
        (sourceMeta.rasterSettings?.blendMode as GlobalCompositeOperation) ?? "source-over";
      ctx.drawImage(sourceCanvas, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";

      targetKLayer.destroyChildren();
      targetKLayer.add(
        new Konva.Image({
          image: merged,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
        }),
      );
      targetKLayer.batchDraw();
      scheduleThumbRefresh(req.targetId);
      canvas.removeLayer(req.sourceId);
    }
    refreshCropBoxOverlay();
    scheduleCanvasRecovery();
  }

  async function restoreMaskFromSnapshot(url: string) {
    if (!stage) return;
    const maskMeta = canvas.layers.find((l) => l.type === "mask");
    if (!maskMeta) return;
    const kLayer = konvaLayers.get(maskMeta.id);
    if (!kLayer) return;

    let img: HTMLImageElement;
    try {
      img = await loadImageEl(url);
    } catch {
      return;
    }

    if (!stage || konvaLayers.get(maskMeta.id) !== kLayer) return;

    kLayer.destroyChildren();
    const kImage = new Konva.Image({
      image: img,
      x: 0,
      y: 0,
      width: canvas.canvasWidth,
      height: canvas.canvasHeight,
      listening: false,
    });
    kLayer.add(kImage);
    kLayer.batchDraw();
    scheduleThumbRefresh(maskMeta.id);
    refreshCropBoxOverlay();
  }

  function scheduleCropBoxRefresh(delayMs = 50) {
    if (cropBoxTimer !== null) clearTimeout(cropBoxTimer);
    cropBoxTimer = setTimeout(() => {
      cropBoxTimer = null;
      refreshCropBoxOverlay();
    }, delayMs);
  }

  function refreshCropBoxOverlay() {
    const active = canvas.activeLayer;
    if (!stage || !active || (active.type !== "mask" && active.type !== "region")) {
      activeCropPlan = null;
      renderCropBoxGroup();
      return;
    }

    const inpaintArea =
      active.type === "mask"
        ? (active.maskSettings?.inpaintArea ?? "whole")
        : (active.regionSettings?.inpaintArea ?? "only_masked");

    if (inpaintArea !== "only_masked") {
      activeCropPlan = null;
      renderCropBoxGroup();
      return;
    }

    const layerCanvas = getLayerCanvas(active.id);
    if (!layerCanvas) {
      activeCropPlan = null;
      renderCropBoxGroup();
      return;
    }

    const rawAlpha = extractAlphaFromCanvas(layerCanvas, 8);
    layerCanvas.width = 0;
    layerCanvas.height = 0;
    const rawBounds = computeMaskBoundsFromAlpha(rawAlpha, canvas.canvasWidth, canvas.canvasHeight, 8);
    if (!rawBounds) {
      activeCropPlan = null;
      renderCropBoxGroup();
      return;
    }

    // Expanding the bounding box by `grow` is mathematically identical to
    // bounds(dilateAlphaMask(rawAlpha, grow)) and avoids scanning 4M+ pixels.
    const grow = active.type === "mask" ? (active.maskSettings?.growMaskBy ?? 6) : generation.growMaskBy;
    const bounds = expandMaskBounds(rawBounds, grow, canvas.canvasWidth, canvas.canvasHeight);

    const padding =
      active.type === "mask"
        ? (active.maskSettings?.onlyMaskedPadding ?? 32)
        : (active.regionSettings?.onlyMaskedPadding ?? 32);
    const targetSize =
      active.type === "mask"
        ? (active.maskSettings?.cropTargetSize ?? 1024)
        : (active.regionSettings?.cropTargetSize ?? 1024);

    activeCropPlan = planMaskedCrop(bounds, canvas.canvasWidth, canvas.canvasHeight, {
      padding,
      targetSize,
      align: 16,
      minCropSize: 64,
    });
    renderCropBoxGroup();
  }

  function renderCropBoxGroup() {
    if (!cropBoxGroup || !uiLayer) return;
    cropBoxGroup.destroyChildren();
    if (!activeCropPlan || !activeCropPlan.isCropped) {
      uiLayer.batchDraw();
      return;
    }

    const { zoom, panX, panY } = canvas.viewport;
    const sx = activeCropPlan.cropX * zoom + panX;
    const sy = activeCropPlan.cropY * zoom + panY;
    const sw = activeCropPlan.cropW * zoom;
    const sh = activeCropPlan.cropH * zoom;

    cropBoxGroup.add(
      new Konva.Rect({
        x: sx,
        y: sy,
        width: sw,
        height: sh,
        stroke: "#38bdf8",
        strokeWidth: 1.5,
        dash: [6, 4],
        listening: false,
      }),
    );

    const badgeText = `${activeCropPlan.cropW}×${activeCropPlan.cropH} → ${activeCropPlan.targetW}×${activeCropPlan.targetH}`;
    const label = new Konva.Label({
      x: sx,
      y: Math.max(4, sy - 20),
      listening: false,
    });
    label.add(
      new Konva.Tag({
        fill: "rgba(15, 23, 42, 0.88)",
        stroke: "#38bdf8",
        strokeWidth: 1,
        cornerRadius: 4,
      }),
    );
    label.add(
      new Konva.Text({
        text: badgeText,
        fontSize: 11,
        fontFamily: "ui-monospace, monospace",
        padding: 3,
        fill: "#bae6fd",
      }),
    );
    cropBoxGroup.add(label);
    uiLayer.batchDraw();
  }

  // Drawing handlers
  function handlePointerDown(e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    const evt = e.evt as MouseEvent;

    if (evt.button === 1) {
      isPanning = true;
      lastPointerPos = stage!.getPointerPosition();
      e.evt.preventDefault();
      return;
    }

    if (canvas.activeTool === "sam3" && (evt.button === 0 || evt.button === 2)) {
      e.evt.preventDefault();
      if (!canvas.sam3Installed) return;
      const pos = getCanvasPos(e);
      if (!pos) return;
      const positive = evt.button === 0 && !evt.altKey;
      canvas.addSam3Point(pos.x, pos.y, positive);
      return;
    }

    const isTemporaryInpaintErase = evt.button === 2 && isInpaintingMode();
    if (evt.button === 2 && !isTemporaryInpaintErase) return;
    if (isTemporaryInpaintErase) e.evt.preventDefault();

    const tool = isTemporaryInpaintErase ? "eraser" : canvas.activeTool;
    const pos = getCanvasPos(e);
    if (!pos) return;

    if (tool === "view") {
      isPanning = true;
      lastPointerPos = stage!.getPointerPosition();
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      const target = getDrawingTargetLayer();
      if (!target) return;
      const { layer, kLayer } = target;

      if (layer.type === "mask" || layer.type === "region") canvas.markMaskEdited();
      canvasHistory.snapshot(layer.id);

      isDrawing = true;
      activeStrokeTool = tool;

      const style = getDrawStyleForLayer(layer);
      const color = tool === "eraser" ? "#000000" : style.color;
      const drawOpacity = tool === "eraser" ? 1 : style.opacity;

      strokePoints = [pos.x, pos.y, pos.x, pos.y];
      currentLine = new Konva.Line({
        stroke: color,
        strokeWidth: canvas.brushSettings.size,
        opacity: drawOpacity,
        globalCompositeOperation: tool === "eraser" ? "destination-out" : "source-over",
        lineCap: "round",
        lineJoin: "round",
        tension: 0,
        points: strokePoints,
        listening: false,
      });

      kLayer.add(currentLine);
      kLayer.batchDraw();
    }

    if (tool === "rectFill") {
      const target = getDrawingTargetLayer();
      if (!target) return;
      const { layer } = target;

      if (layer.type === "mask" || layer.type === "region") canvas.markMaskEdited();
      canvasHistory.snapshot(layer.id);

      isDrawingRect = true;
      rectStartPos = pos;

      const style = getDrawStyleForLayer(layer);
      rectPreview = new Konva.Rect({
        x: pos.x,
        y: pos.y,
        width: 0,
        height: 0,
        fill: style.color,
        opacity: layer.type === "mask" || layer.type === "region" ? 0.35 : 0.4,
        listening: false,
      });
      uiLayer?.add(rectPreview);
    }

    if (tool === "eyedropper") {
      sampleColor(pos);
    }

    if (tool === "lasso") {
      const target = getDrawingTargetLayer();
      if (!target) return;
      const { layer } = target;

      if (layer.type === "mask" || layer.type === "region") canvas.markMaskEdited();
      canvasHistory.snapshot(layer.id);

      isLasso = true;
      lassoPoints = [pos.x, pos.y];

      const style = getDrawStyleForLayer(layer);
      const { zoom, panX, panY } = canvas.viewport;
      lassoPreviewLine = new Konva.Line({
        points: [pos.x * zoom + panX, pos.y * zoom + panY],
        stroke: style.color,
        strokeWidth: 1.5,
        dash: [4, 4],
        closed: false,
        listening: false,
      });
      uiLayer?.add(lassoPreviewLine);
      uiLayer?.batchDraw();
    }

    if (tool === "move") {
      const layer = canvas.activeLayer;
      if (!layer || layer.locked) return;

      const kLayer = getActiveKonvaLayer();
      if (!kLayer) return;

      canvasHistory.snapshot(layer.id);
      canvas.beginMove(layer.id, pos.x, pos.y);

      isMovingLayer = true;
      moveStartPos = pos;
      moveNodeStarts = kLayer.getChildren().map((node) => ({
        node,
        x: node.x(),
        y: node.y(),
      }));
    }
  }

  function handlePointerMove(e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    if (!stage) return;

    const pointerPos = stage.getPointerPosition();
    if (!pointerPos) return;

    const canvasPos = getCanvasPos(e);
    const now = performance.now();
    if (now - lastCursorStoreUpdate >= 50) {
      lastCursorStoreUpdate = now;
      canvas.cursorPos = canvasPos;
    }

    if (brushCursor && canvasPos) {
      const tool = activeStrokeTool ?? canvas.activeTool;
      const layer = canvas.activeLayer;
      const canDrawOnLayer = Boolean(layer && !layer.locked && layer.visible);
      const showCursor = (tool === "brush" || tool === "eraser") && canDrawOnLayer;
      const { zoom, panX, panY } = canvas.viewport;
      pendingCursorScreen = {
        x: canvasPos.x * zoom + panX,
        y: canvasPos.y * zoom + panY,
        r: (canvas.brushSettings.size * zoom) / 2,
        stroke: tool === "eraser" ? "#ffffff" : canvas.foregroundColor,
        show: showCursor,
      };
      if (uiCursorRaf === null) {
        uiCursorRaf = requestAnimationFrame(() => {
          uiCursorRaf = null;
          if (!brushCursor || !pendingCursorScreen) return;
          brushCursor.visible(pendingCursorScreen.show);
          if (pendingCursorScreen.show) {
            brushCursor.x(pendingCursorScreen.x);
            brushCursor.y(pendingCursorScreen.y);
            brushCursor.radius(pendingCursorScreen.r);
            brushCursor.stroke(pendingCursorScreen.stroke);
            brushCursor.strokeWidth(1.5);
          }
          uiLayer?.batchDraw();
        });
      }
    }

    if (isPanning && lastPointerPos) {
      const dx = pointerPos.x - lastPointerPos.x;
      const dy = pointerPos.y - lastPointerPos.y;
      canvas.viewport = {
        ...canvas.viewport,
        panX: canvas.viewport.panX + dx,
        panY: canvas.viewport.panY + dy,
      };
      lastPointerPos = pointerPos;
      scheduleViewportApply();
      return;
    }

    if (isDrawing && currentLine && canvasPos) {
      const len = strokePoints.length;
      const prevX = strokePoints[len - 2];
      const prevY = strokePoints[len - 1];
      const dx = canvasPos.x - prevX;
      const dy = canvasPos.y - prevY;
      // Skip sub-1.5px jitter to keep long strokes lean and responsive
      if (dx * dx + dy * dy >= 2.25) {
        strokePoints.push(canvasPos.x, canvasPos.y);
        currentLine.points(strokePoints);
        if (strokeDrawRaf === null) {
          strokeDrawRaf = requestAnimationFrame(() => {
            strokeDrawRaf = null;
            currentLine?.getLayer()?.batchDraw();
          });
        }
      }
    }

    if (isDrawingRect && rectPreview && rectStartPos) {
      const pos = getCanvasPos(e);
      if (!pos) return;

      const x = Math.min(rectStartPos.x, pos.x);
      const y = Math.min(rectStartPos.y, pos.y);
      const w = Math.abs(pos.x - rectStartPos.x);
      const h = Math.abs(pos.y - rectStartPos.y);

      const { zoom, panX, panY } = canvas.viewport;
      rectPreview.x(x * zoom + panX);
      rectPreview.y(y * zoom + panY);
      rectPreview.width(w * zoom);
      rectPreview.height(h * zoom);
      uiLayer?.batchDraw();
    }

    if (isMovingLayer && moveStartPos) {
      const pos = getCanvasPos(e);
      if (!pos) return;

      const dx = pos.x - moveStartPos.x;
      const dy = pos.y - moveStartPos.y;
      canvas.updateMove(pos.x, pos.y);

      for (const entry of moveNodeStarts) {
        entry.node.x(entry.x + dx);
        entry.node.y(entry.y + dy);
      }
      getActiveKonvaLayer()?.batchDraw();
    }

    if (isLasso && lassoPreviewLine) {
      const pos = getCanvasPos(e);
      if (!pos) return;

      lassoPoints.push(pos.x, pos.y);
      const { zoom, panX, panY } = canvas.viewport;
      const prev = lassoPreviewLine.points();
      prev.push(pos.x * zoom + panX, pos.y * zoom + panY);
      lassoPreviewLine.points(prev);
      uiLayer?.batchDraw();
    }

    // ONLY sample full-stage pixels when eyedropper is actually active!
    if (canvas.activeTool === "eyedropper" && tooltipRaf === null) {
      tooltipRaf = requestAnimationFrame(updateTooltip);
    }
  }

  function handlePointerUp(e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    if (isPanning) {
      isPanning = false;
      lastPointerPos = null;
      return;
    }

    if (tooltipVisible) {
      tooltipVisible = false;
    }

    let shouldAutoCommitMask = false;
    let needsCropRefresh = false;
    let committedChange = false;

    if (isDrawing) {
      if (strokeDrawRaf !== null) {
        cancelAnimationFrame(strokeDrawRaf);
        strokeDrawRaf = null;
      }
      currentLine?.getLayer()?.batchDraw();
      const strokeLayerId = currentLine?.getLayer()?.id();
      isDrawing = false;
      currentLine = null;
      strokePoints = [];
      activeStrokeTool = null;
      shouldAutoCommitMask = true;
      needsCropRefresh = true;
      committedChange = true;
      if (strokeLayerId) scheduleThumbRefresh(strokeLayerId);
    }

    if (isDrawingRect && rectStartPos) {
      isDrawingRect = false;
      const pos = getCanvasPos(e);
      if (pos) {
        const target = getDrawingTargetLayer();
        if (target) {
          const { layer, kLayer } = target;
          const x = Math.min(rectStartPos.x, pos.x);
          const y = Math.min(rectStartPos.y, pos.y);
          const w = Math.abs(pos.x - rectStartPos.x);
          const h = Math.abs(pos.y - rectStartPos.y);

          if (w > 1 && h > 1) {
            const style = getDrawStyleForLayer(layer);
            const rect = new Konva.Rect({
              x,
              y,
              width: w,
              height: h,
              fill: style.color,
              opacity: style.opacity,
              listening: false,
            });
            kLayer.add(rect);
            kLayer.batchDraw();
            shouldAutoCommitMask = true;
            needsCropRefresh = true;
            committedChange = true;
            scheduleThumbRefresh(layer.id);
          }
        }
      }

      if (rectPreview) {
        rectPreview.destroy();
        rectPreview = null;
        uiLayer?.batchDraw();
      }
      rectStartPos = null;
    }

    if (isLasso) {
      isLasso = false;
      const target = getDrawingTargetLayer();
      if (target && lassoPoints.length >= 6) {
        const { layer, kLayer } = target;
        const style = getDrawStyleForLayer(layer);
        const shape = new Konva.Line({
          points: [...lassoPoints],
          closed: true,
          fill: style.color,
          opacity: style.opacity,
          listening: false,
        });
        kLayer.add(shape);
        kLayer.batchDraw();
        shouldAutoCommitMask = true;
        needsCropRefresh = true;
        committedChange = true;
        scheduleThumbRefresh(layer.id);
      }
      lassoPoints = [];
      if (lassoPreviewLine) {
        lassoPreviewLine.destroy();
        lassoPreviewLine = null;
        uiLayer?.batchDraw();
      }
    }

    if (isMovingLayer) {
      isMovingLayer = false;
      moveStartPos = null;
      moveNodeStarts = [];
      canvas.endMove();
      needsCropRefresh = true;
      committedChange = true;
      if (canvas.activeLayerId) scheduleThumbRefresh(canvas.activeLayerId);
    }

    if (needsCropRefresh) {
      refreshCropBoxOverlay();
    }

    if (shouldAutoCommitMask) {
      void autoCommitMaskIfNeeded();
    }
    if (committedChange) {
      scheduleCanvasRecovery();
    }
  }

  function handlePointerLeave() {
    tooltipVisible = false;
    canvas.isPointerOverStage = false;
    canvas.cursorPos = null;
    if (brushCursor) {
      brushCursor.visible(false);
      uiLayer?.batchDraw();
    }

    if (isSpacePanning) {
      isSpacePanning = false;
      panHoldKey = null;
      canvas.restorePreviousTool();
    }

    if (isPanning) {
      isPanning = false;
      lastPointerPos = null;
    }

    if (isDrawing) {
      if (strokeDrawRaf !== null) {
        cancelAnimationFrame(strokeDrawRaf);
        strokeDrawRaf = null;
      }
      currentLine?.getLayer()?.batchDraw();
      const strokeLayerId = currentLine?.getLayer()?.id();
      isDrawing = false;
      currentLine = null;
      strokePoints = [];
      activeStrokeTool = null;
      if (strokeLayerId) scheduleThumbRefresh(strokeLayerId);
      refreshCropBoxOverlay();
      void autoCommitMaskIfNeeded();
      scheduleCanvasRecovery();
    }

    if (isDrawingRect) {
      isDrawingRect = false;
      rectStartPos = null;
      if (rectPreview) {
        rectPreview.destroy();
        rectPreview = null;
        uiLayer?.batchDraw();
      }
    }

    if (isLasso) {
      isLasso = false;
      lassoPoints = [];
      if (lassoPreviewLine) {
        lassoPreviewLine.destroy();
        lassoPreviewLine = null;
        uiLayer?.batchDraw();
      }
    }

    if (isMovingLayer) {
      isMovingLayer = false;
      moveStartPos = null;
      moveNodeStarts = [];
      canvas.endMove();
    }
  }

  function handlePointerEnter() {
    canvas.isPointerOverStage = true;
  }

  function handleWheel(e: Konva.KonvaEventObject<WheelEvent>) {
    e.evt.preventDefault();
    const pointerPos = stage!.getPointerPosition();
    if (!pointerPos) return;

    const delta = e.evt.deltaY;
    const scaleBy = 1.08;
    const oldZoom = canvas.viewport.zoom;
    const newZoom = delta > 0 ? oldZoom / scaleBy : oldZoom * scaleBy;

    canvas.setZoom(newZoom, pointerPos.x, pointerPos.y);
    scheduleViewportApply();
  }

  function sampleColor(pos: { x: number; y: number }) {
    if (!stage) return;

    const compositeCanvas = withCompositedLayerOpacities(() => stage!.toCanvas({ pixelRatio: 1 }));
    const ctx = compositeCanvas.getContext("2d")!;
    const { zoom, panX, panY } = canvas.viewport;
    const screenX = pos.x * zoom + panX;
    const screenY = pos.y * zoom + panY;
    const pixel = ctx.getImageData(Math.round(screenX), Math.round(screenY), 1, 1).data;
    compositeCanvas.width = 0;
    compositeCanvas.height = 0;

    if (pixel[3] > 0) {
      const hex = `#${pixel[0].toString(16).padStart(2, "0")}${pixel[1].toString(16).padStart(2, "0")}${pixel[2].toString(16).padStart(2, "0")}`;
      canvas.foregroundColor = hex;
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.code === "Escape" && isLasso) {
      isLasso = false;
      lassoPoints = [];
      if (lassoPreviewLine) {
        lassoPreviewLine.destroy();
        lassoPreviewLine = null;
        uiLayer?.batchDraw();
      }
      return;
    }

    if (!canvas.isCanvasMode) return;
    if (e.defaultPrevented || document.querySelector("[data-modal-open]") || isTypingTarget(e.target)) return;

    if (shortcuts.matches("canvas.pan_hold", e) && !isSpacePanning && !e.repeat) {
      isSpacePanning = true;
      panHoldKey = e.code || e.key.toLowerCase();
      canvas.setTool("view");
      e.preventDefault();
    }

    if (
      e.altKey &&
      !isAltEyedropper &&
      !e.repeat &&
      canvas.activeTool !== "eyedropper" &&
      canvas.activeTool !== "sam3"
    ) {
      isAltEyedropper = true;
      canvas.setTool("eyedropper");
      e.preventDefault();
    }
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (
      isSpacePanning &&
      ((panHoldKey && (e.code === panHoldKey || e.key.toLowerCase() === panHoldKey)) ||
        (!shortcuts.isCustomized("canvas.pan_hold") && e.code === "Space"))
    ) {
      isSpacePanning = false;
      panHoldKey = null;
      canvas.restorePreviousTool();
    }

    if (isAltEyedropper && !e.altKey) {
      isAltEyedropper = false;
      canvas.restorePreviousTool();
    }
  }

  function handleWindowBlur() {
    const needRestore = isAltEyedropper || isSpacePanning;
    isAltEyedropper = false;
    isSpacePanning = false;
    panHoldKey = null;
    if (needRestore) {
      canvas.restorePreviousTool();
    }
    if (isPanning) {
      isPanning = false;
      lastPointerPos = null;
    }
  }

  // Reactive effects
  $effect(() => {
    void canvas.layers;
    const structureChanged = syncKonvaLayers();
    if (structureChanged) {
      applyViewport();
    }

    const restoreUrl = canvas.pendingMaskRestoreUrl;
    if (restoreUrl) {
      canvas.pendingMaskRestoreUrl = null;
      void restoreMaskFromSnapshot(restoreUrl);
    }

    for (const layer of canvas.layers) {
      if (!thumbInitialized.has(layer.id)) {
        thumbInitialized.add(layer.id);
        scheduleThumbRefresh(layer.id);
      }
    }
    for (const id of [...thumbInitialized]) {
      if (!canvas.layers.find((l) => l.id === id)) {
        thumbInitialized.delete(id);
        const timer = thumbTimers.get(id);
        if (timer !== undefined) {
          clearTimeout(timer);
          thumbTimers.delete(id);
        }
      }
    }
  });

  $effect(() => {
    const hydrations = canvas.consumeLayerHydrations();
    if (hydrations.length > 0) {
      void processHydrationQueue(hydrations);
    }
  });

  $effect(() => {
    const dupes = canvas.consumeLayerDuplicates();
    if (dupes.length > 0) {
      void processDuplicateQueue(dupes);
    }
  });

  $effect(() => {
    const merges = canvas.consumeLayerMerges();
    if (merges.length > 0) {
      void processMergeQueue(merges);
    }
  });

  $effect(() => {
    void canvas.activeLayerId;
    const active = canvas.activeLayer;
    void active?.maskSettings?.inpaintArea;
    void active?.maskSettings?.onlyMaskedPadding;
    void active?.maskSettings?.cropTargetSize;
    void active?.maskSettings?.growMaskBy;
    void active?.regionSettings?.inpaintArea;
    void active?.regionSettings?.onlyMaskedPadding;
    void active?.regionSettings?.cropTargetSize;
    scheduleCropBoxRefresh(50);
  });

  let historyDims = { w: 0, h: 0 };
  $effect(() => {
    const w = canvas.canvasWidth;
    const h = canvas.canvasHeight;
    if (w === historyDims.w && h === historyDims.h) return;
    const hadDims = historyDims.w !== 0 || historyDims.h !== 0;
    historyDims = { w, h };
    canvasHistory.setRefs(konvaLayers, w, h);
    if (hadDims) canvasHistory.clear();
  });

  $effect(() => {
    void canvas.viewport;
    scheduleViewportApply();
  });

  let lastFitRequest = canvas.fitRequestCount;
  $effect(() => {
    const req = canvas.fitRequestCount;
    if (req === lastFitRequest) return;
    lastFitRequest = req;
    if (!stage || containerW <= 0 || containerH <= 0) return;
    canvas.zoomToFit(containerW, containerH);
    applyViewport();
  });

  $effect(() => {
    void canvas.showCheckerboard;
    if (bgLayer) {
      if (canvas.showCheckerboard) {
        drawCheckerboard();
      } else {
        bgLayer.destroyChildren();
        bgLayer.batchDraw();
      }
    }
  });

  $effect(() => {
    const previewUrl = !canvas.compareOriginal ? canvas.activePreviewUrl : null;
    updatePendingResultImage(previewUrl);
  });

  $effect(() => {
    const opacity = canvas.previewOpacity;
    if (pendingResultNode && pendingResultLayer) {
      pendingResultNode.opacity(opacity);
      pendingResultLayer.batchDraw();
    }
  });

  $effect(() => {
    const hide = hideInpaintMask;
    void canvas.layers;
    if (!stage) return;
    for (const layer of canvas.layers) {
      if (layer.type !== "mask" && layer.type !== "region") continue;
      const kLayer = konvaLayers.get(layer.id);
      if (!kLayer) continue;
      kLayer.visible(layer.visible && !hide);
    }
    stage.batchDraw();
  });

  $effect(() => {
    void canvas.persistedMaskPreviewUrl;
    void canvas.maskOverlayVisible;
    void canvas.maskOverlayColor;
    void canvas.maskOverlayOpacity;
    void canvas.canvasWidth;
    void canvas.canvasHeight;
    updatePersistedMaskOverlay(canvas.persistedMaskPreviewUrl);
  });

  async function updateSam3MaskOverlay() {
    if (!sam3OverlayLayer) return;
    const seq = ++sam3MaskSeq;
    const b64 = canvas.sam3MaskBase64;
    if (!b64) {
      if (sam3MaskNode) {
        sam3MaskNode.destroy();
        sam3MaskNode = null;
      }
      sam3OverlayLayer.batchDraw();
      return;
    }

    try {
      const alphaCanvas = await decodeSam3MaskToAlphaCanvas(
        b64,
        canvas.canvasWidth,
        canvas.canvasHeight,
        canvas.sam3Inverted,
      );
      if (seq !== sam3MaskSeq || !sam3OverlayLayer) return;
      const tinted = tintAlphaMaskCanvas(alphaCanvas, "#38bdf8", 0.48);
      if (!sam3MaskNode) {
        sam3MaskNode = new Konva.Image({
          image: tinted,
          x: 0,
          y: 0,
          width: canvas.canvasWidth,
          height: canvas.canvasHeight,
          listening: false,
        });
        sam3OverlayLayer.add(sam3MaskNode);
      } else {
        sam3MaskNode.image(tinted);
        sam3MaskNode.width(canvas.canvasWidth);
        sam3MaskNode.height(canvas.canvasHeight);
      }
      sam3OverlayLayer.batchDraw();
    } catch {
      // Ignore transient decode failures
    }
  }

  function renderSam3Points() {
    if (!sam3PointsGroup || !uiLayer) return;
    sam3PointsGroup.destroyChildren();
    const { zoom, panX, panY } = canvas.viewport;
    for (const pt of canvas.sam3Points) {
      const sx = pt.x * zoom + panX;
      const sy = pt.y * zoom + panY;
      sam3PointsGroup.add(
        new Konva.Circle({
          x: sx,
          y: sy,
          radius: 7,
          fill: pt.positive ? "#10b981" : "#ef4444",
          stroke: "#ffffff",
          strokeWidth: 1.5,
          listening: false,
        }),
      );
      sam3PointsGroup.add(
        new Konva.Line({
          points: [sx - 3.5, sy, sx + 3.5, sy],
          stroke: "#ffffff",
          strokeWidth: 1.5,
          lineCap: "round",
          listening: false,
        }),
      );
      if (pt.positive) {
        sam3PointsGroup.add(
          new Konva.Line({
            points: [sx, sy - 3.5, sx, sy + 3.5],
            stroke: "#ffffff",
            strokeWidth: 1.5,
            lineCap: "round",
            listening: false,
          }),
        );
      }
    }
    uiLayer.batchDraw();
  }

  $effect(() => {
    void canvas.sam3MaskBase64;
    void canvas.sam3Inverted;
    void canvas.canvasWidth;
    void canvas.canvasHeight;
    void updateSam3MaskOverlay();
  });

  $effect(() => {
    void canvas.sam3Points;
    renderSam3Points();
  });

  function getSam3SourceCanvas(): HTMLCanvasElement | null {
    return getRasterComposite();
  }

  async function applySam3MaskCanvas(alphaCanvas: HTMLCanvasElement) {
    const active = canvas.activeLayer;
    let targetLayer =
      active && (active.type === "mask" || active.type === "region") && !active.locked
        ? active
        : canvas.layers.find((l) => l.type === "mask" && !l.locked) ?? null;

    if (!targetLayer) {
      const id = canvas.addLayer("mask");
      syncKonvaLayers();
      targetLayer = canvas.layers.find((l) => l.id === id) ?? null;
    }
    if (!targetLayer) return;

    const kLayer = konvaLayers.get(targetLayer.id);
    if (!kLayer) return;

    canvas.markMaskEdited();
    canvasHistory.snapshot(targetLayer.id);

    const tintColor =
      targetLayer.type === "region"
        ? (targetLayer.regionSettings?.color ?? "#f59e0b")
        : (targetLayer.maskSettings?.color ?? canvas.maskOverlayColor);

    const tinted = tintAlphaMaskCanvas(alphaCanvas, tintColor, 1);
    const kImage = new Konva.Image({
      image: tinted,
      x: 0,
      y: 0,
      width: canvas.canvasWidth,
      height: canvas.canvasHeight,
      listening: false,
    });
    kLayer.add(kImage);
    kLayer.batchDraw();
    scheduleThumbRefresh(targetLayer.id);
    refreshCropBoxOverlay();
    await autoCommitMaskIfNeeded();
    scheduleCanvasRecovery();
  }

  function scheduleCanvasRecovery() {
    recoveryDirty = true;
    onUserEdit?.();
    if (recoveryTimer !== null) clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      void saveRecoveryNow();
    }, 1500);
  }

  async function exportKonvaLayerBlob(
    kLayer: Konva.Layer | undefined,
    width: number,
    height: number,
  ): Promise<Blob | null> {
    if (!kLayer || kLayer.getChildren().length === 0) return null;
    const origScale = kLayer.scaleX();
    const origX = kLayer.x();
    const origY = kLayer.y();
    const origVisible = kLayer.visible();
    let exported: HTMLCanvasElement;
    kLayer.scaleX(1);
    kLayer.scaleY(1);
    kLayer.x(0);
    kLayer.y(0);
    kLayer.visible(true);
    try {
      exported = kLayer.toCanvas({
        pixelRatio: 1,
        width,
        height,
      });
    } finally {
      kLayer.scaleX(origScale);
      kLayer.scaleY(origScale);
      kLayer.x(origX);
      kLayer.y(origY);
      kLayer.visible(origVisible);
    }
    const ctx = exported.getContext("2d");
    if (!ctx) {
      releaseCanvas(exported);
      return null;
    }
    const data = ctx.getImageData(0, 0, exported.width, exported.height).data;
    let hasPixels = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        hasPixels = true;
        break;
      }
    }
    if (!hasPixels) {
      releaseCanvas(exported);
      return null;
    }
    try {
      return await new Promise<Blob | null>((resolve) => exported.toBlob(resolve, "image/png"));
    } finally {
      releaseCanvas(exported);
    }
  }

  async function exportReferenceBlob(): Promise<Blob | null> {
    const baseLayer = canvas.baseLayer;
    if (baseLayer) {
      const kLayer = konvaLayers.get(baseLayer.id);
      const blob = await exportKonvaLayerBlob(kLayer, canvas.canvasWidth, canvas.canvasHeight);
      if (blob) return blob;
    }
    const url = canvas.baseImageUrl ?? canvas.effectiveReferenceImage;
    if (url) {
      try {
        const resp = await fetch(url);
        if (resp.ok) return await resp.blob();
      } catch {
        // Ignore fetch failure during autosave
      }
    }
    return null;
  }

  export async function saveRecoveryNow(): Promise<boolean> {
    if (!stage || canvas.layers.length === 0) return false;
    const seq = ++recoverySeq;
    const layersSnapshot: CanvasRecoveryRecord["meta"]["layers"] = canvas.layers.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      visible: l.visible,
      opacity: l.opacity,
      locked: l.locked,
      order: l.order,
      ...(l.maskSettings ? { maskSettings: { ...l.maskSettings } } : {}),
      ...(l.regionSettings ? { regionSettings: { ...l.regionSettings } } : {}),
      ...(l.controlnetSettings ? { controlnetSettings: { ...l.controlnetSettings } } : {}),
      ...(l.rasterSettings ? { rasterSettings: { ...l.rasterSettings, imageUrl: null } } : {}),
    }));
    const w = canvas.canvasWidth;
    const h = canvas.canvasHeight;
    const mode = generation.mode;
    const inpaintDrawMode = canvas.inpaintDrawMode;
    const activeLayerId = canvas.activeLayerId;
    const uploadedInputName = generation.inputImage;

    const layerBlobs: (Blob | null)[] = [];
    for (const meta of layersSnapshot) {
      const blob = await exportKonvaLayerBlob(konvaLayers.get(meta.id), w, h);
      if (seq !== recoverySeq || !stage) return false;
      layerBlobs.push(blob);
      await yieldToMainThread();
      if (seq !== recoverySeq || !stage) return false;
    }

    const referenceBlob = await exportReferenceBlob();
    if (seq !== recoverySeq || !stage) return false;

    const record: CanvasRecoveryRecord = {
      meta: {
        version: 1,
        savedAt: Date.now(),
        canvasWidth: w,
        canvasHeight: h,
        mode,
        inpaintDrawMode,
        layers: layersSnapshot,
        activeLayerId,
        uploadedInputName,
        hasReferenceImage: Boolean(referenceBlob),
      },
      layerBlobs,
      referenceBlob,
    };
    const ok = await saveCanvasRecovery(record);
    if (ok) {
      recoveryDirty = false;
      canvas.recoverableDraft = null;
    }
    return ok;
  }

  export async function restoreFromRecovery(): Promise<boolean> {
    const rec = await loadCanvasRecovery();
    if (!rec || !stage) {
      canvas.recoverableDraft = null;
      canvas.pendingRecoveryRestore = false;
      if (!rec) gallery.showToast(locale.t("recovery.restore_failed"), "error");
      return false;
    }

    // Apply dimensions across both stores before any await so CanvasEditor's
    // dimension-sync effect does not re-init and wipe restored layers.
    generation.width = rec.meta.canvasWidth;
    generation.height = rec.meta.canvasHeight;
    if (rec.meta.mode === "inpainting" || rec.meta.mode === "img2img") {
      generation.mode = rec.meta.mode;
    }
    canvas.inpaintDrawMode = rec.meta.inpaintDrawMode;
    canvas.canvasWidth = rec.meta.canvasWidth;
    canvas.canvasHeight = rec.meta.canvasHeight;
    canvas.boundingBox = {
      x: 0,
      y: 0,
      width: rec.meta.canvasWidth,
      height: rec.meta.canvasHeight,
      locked: false,
    };
    const restoredLayers: CanvasLayer[] = rec.meta.layers.map((l, idx) => {
      if (l.type === "mask") {
        return {
          ...l,
          maskSettings: { ...defaultMaskSettings(idx), ...(l.maskSettings ?? {}) },
        };
      }
      if (l.type === "region") {
        return {
          ...l,
          regionSettings: { ...defaultRegionSettings(idx), ...(l.regionSettings ?? {}) },
        };
      }
      if (l.type === "controlnet") {
        return {
          ...l,
          controlnetSettings: { ...defaultControlNetSettings(), ...(l.controlnetSettings ?? {}) },
        };
      }
      return {
        ...l,
        rasterSettings: {
          ...defaultRasterSettings(idx === 0 ? "base" : "paint", idx === 0),
          ...(l.rasterSettings ?? {}),
          imageUrl: null,
        },
      };
    });
    canvas.layers = restoredLayers;
    canvas.activeLayerId = rec.meta.activeLayerId;
    canvas.layerThumbnails = {};
    canvas.persistedMaskPreviewUrl = null;
    historyDims = { w: rec.meta.canvasWidth, h: rec.meta.canvasHeight };

    syncKonvaLayers();
    drawCheckerboard();
    canvasHistory.setRefs(konvaLayers, rec.meta.canvasWidth, rec.meta.canvasHeight);
    canvasHistory.clear();

    for (let i = 0; i < rec.meta.layers.length; i++) {
      const layerMeta = rec.meta.layers[i];
      const blob = rec.layerBlobs[i];
      const kLayer = konvaLayers.get(layerMeta.id);
      if (!kLayer) continue;
      kLayer.destroyChildren();
      if (blob) {
        const url = URL.createObjectURL(blob);
        try {
          const img = await loadImageEl(url);
          if (!stage || konvaLayers.get(layerMeta.id) !== kLayer) continue;
          kLayer.add(
            new Konva.Image({
              image: img,
              x: 0,
              y: 0,
              width: rec.meta.canvasWidth,
              height: rec.meta.canvasHeight,
              listening: false,
            }),
          );
          kLayer.batchDraw();
          scheduleThumbRefresh(layerMeta.id);
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    }

    if (rec.referenceBlob) {
      const refUrl = URL.createObjectURL(rec.referenceBlob);
      canvas.setReferenceImage(refUrl);
      const baseLayer = canvas.baseLayer;
      if (baseLayer) {
        canvas.layers = canvas.layers.map((l) =>
          l.id === baseLayer.id
            ? {
                ...l,
                rasterSettings: {
                  ...(l.rasterSettings ?? defaultRasterSettings("base", true)),
                  isBase: true,
                  imageUrl: refUrl,
                },
              }
            : l,
        );
        canvas.setLayerThumbnail(baseLayer.id, refUrl);
        const baseKLayer = konvaLayers.get(baseLayer.id);
        if (baseKLayer && baseKLayer.getChildren().length === 0) {
          try {
            const img = await loadImageEl(refUrl);
            if (stage && konvaLayers.get(baseLayer.id) === baseKLayer) {
              baseKLayer.add(
                new Konva.Image({
                  image: img,
                  x: 0,
                  y: 0,
                  width: rec.meta.canvasWidth,
                  height: rec.meta.canvasHeight,
                  listening: false,
                }),
              );
              baseKLayer.batchDraw();
            }
          } catch {
            // Keep reference URL even if Konva decode fails
          }
        }
      }
      try {
        const buf = await rec.referenceBlob.arrayBuffer();
        const uploaded = await uploadImageBytes(
          new Uint8Array(buf),
          "recovered_reference.png",
          generation.isNovelAi || generation.isComfyPartner,
        );
        generation.inputImage = uploaded.name;
        if (baseLayer) {
          canvas.layers = canvas.layers.map((l) =>
            l.id === baseLayer.id
              ? {
                  ...l,
                  rasterSettings: {
                    ...(l.rasterSettings ?? defaultRasterSettings("base", true)),
                    uploadedInputName: uploaded.name,
                  },
                }
              : l,
          );
        }
      } catch {
        generation.inputImage = rec.meta.uploadedInputName;
      }
    } else if (rec.meta.uploadedInputName) {
      generation.inputImage = rec.meta.uploadedInputName;
    }

    syncKonvaLayers();
    recoveryDirty = false;
    canvas.recoverableDraft = null;
    canvas.pendingRecoveryRestore = false;

    canvas.zoomToFit(containerW, containerH);
    applyViewport();
    scheduleCropBoxRefresh(50);
    if (generation.mode === "inpainting") {
      await autoCommitMaskIfNeeded();
    }
    gallery.showToast(locale.t("recovery.restored"), "success");
    return true;
  }

  // Public API for export
  export function getLayerCanvas(layerId: string): HTMLCanvasElement | null {
    if (!stage) return null;
    const kLayer = konvaLayers.get(layerId);
    if (!kLayer) return null;

    const origScale = kLayer.scaleX();
    const origX = kLayer.x();
    const origY = kLayer.y();
    const origOpacity = kLayer.opacity();
    const origVisible = kLayer.visible();

    kLayer.scaleX(1);
    kLayer.scaleY(1);
    kLayer.x(0);
    kLayer.y(0);
    kLayer.opacity(1);
    kLayer.visible(true);

    try {
      return kLayer.toCanvas({
        pixelRatio: 1,
        width: canvas.canvasWidth,
        height: canvas.canvasHeight,
      });
    } finally {
      kLayer.scaleX(origScale);
      kLayer.scaleY(origScale);
      kLayer.x(origX);
      kLayer.y(origY);
      kLayer.opacity(origOpacity);
      kLayer.visible(origVisible);
    }
  }

  export function getRasterComposite(): HTMLCanvasElement | null {
    if (!stage) return null;

    const offscreen = document.createElement("canvas");
    offscreen.width = canvas.canvasWidth;
    offscreen.height = canvas.canvasHeight;
    const ctx = offscreen.getContext("2d")!;

    const sorted = [...canvas.layers]
      .filter((l) => l.type === "raster" && l.visible)
      .sort((a, b) => a.order - b.order);

    for (const layer of sorted) {
      const layerCanvas = getLayerCanvas(layer.id);
      if (!layerCanvas) continue;

      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation =
        (layer.rasterSettings?.blendMode as GlobalCompositeOperation) ?? "source-over";
      ctx.drawImage(layerCanvas, 0, 0);
      layerCanvas.width = 0;
      layerCanvas.height = 0;
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    return offscreen;
  }

  export function getMaskCanvas(): HTMLCanvasElement | null {
    if (!stage) return null;

    const maskLayers = canvas.layers.filter(
      (l) => l.type === "mask" && l.visible && (l.maskSettings?.enabled ?? true),
    );
    if (maskLayers.length === 0) return null;

    const offscreen = document.createElement("canvas");
    offscreen.width = canvas.canvasWidth;
    offscreen.height = canvas.canvasHeight;
    const ctx = offscreen.getContext("2d")!;

    for (const layer of maskLayers) {
      const layerCanvas = getLayerCanvas(layer.id);
      if (!layerCanvas) continue;
      ctx.drawImage(layerCanvas, 0, 0);
      layerCanvas.width = 0;
      layerCanvas.height = 0;
    }

    return offscreen;
  }

  function getCursorClass(): string {
    const tool = canvas.activeTool;
    if (isPanning || tool === "view") return "cursor-grab";
    if (
      tool === "brush" ||
      tool === "eraser" ||
      tool === "rectFill" ||
      tool === "lasso"
    ) {
      const layer = canvas.activeLayer;
      if (!layer || layer.locked || !layer.visible) return "cursor-not-allowed";
    }
    if (tool === "move") return "cursor-move";
    if (tool === "sam3") return canvas.sam3Installed ? "cursor-crosshair" : "cursor-not-allowed";
    if (tool === "eyedropper" || tool === "lasso") return "cursor-crosshair";
    if (tool === "brush" || tool === "eraser") return "cursor-none";
    return "cursor-default";
  }
</script>

<svelte:window onkeydown={handleKeyDown} onkeyup={handleKeyUp} onblur={handleWindowBlur} />

<div
  class="w-full h-full relative overflow-hidden bg-neutral-950 {getCursorClass()}"
  data-drop-zone={generation.mode === "inpainting" ? "img-input" : undefined}
  bind:this={containerEl}
>
  {#if tooltipVisible}
    <div
      class="absolute pointer-events-none"
      style="left: {tooltipPos.x}px; top: {tooltipPos.y}px; z-index: 100;"
    >
      <ColorTooltip color={tooltipColor} />
    </div>
  {/if}
</div>
