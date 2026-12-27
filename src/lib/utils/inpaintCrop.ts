export type InpaintAreaMode = "whole" | "only_masked";

export interface MaskBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  pixelCount: number;
}

export interface CropPlan {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  targetW: number;
  targetH: number;
  fullW: number;
  fullH: number;
  isCropped: boolean;
}

export interface PlanMaskedCropOptions {
  padding: number;
  targetSize: number;
  align?: number;
  minCropSize?: number;
}

export interface PreparedStepBuffers {
  cropPlan: CropPlan;
  blendAlphaFull: Uint8Array;
  blendAlphaCrop: Uint8Array;
  inputPngBytes: Uint8Array;
  maskPngBytes: Uint8Array;
  controlnetPngBytes: Uint8Array | null;
}

/** Yield back to the browser/webview event loop so UI updates and paint frames stay responsive. */
export function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/** Release a temporary HTMLCanvasElement's backing store promptly (helps WebKitGTK SHM RAM). */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined): void {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

/** Expand a mask bounding box by `grow` pixels on all four sides, clamped to canvas dimensions. */
export function expandMaskBounds(
  bounds: MaskBounds,
  grow: number,
  width: number,
  height: number,
): MaskBounds {
  const g = Math.max(0, Math.round(grow));
  if (g === 0) return bounds;
  return {
    minX: Math.max(0, bounds.minX - g),
    minY: Math.max(0, bounds.minY - g),
    maxX: Math.min(Math.max(0, width - 1), bounds.maxX + g),
    maxY: Math.min(Math.max(0, height - 1), bounds.maxY + g),
    pixelCount: bounds.pixelCount,
  };
}

export interface StitchedInpaintOutput {
  fullCanvas: HTMLCanvasElement;
  patchCanvas: HTMLCanvasElement;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function snapDimension(value: number, align: number, minVal: number, maxVal: number): number {
  const step = Math.max(1, Math.round(align));
  const snapped = Math.round(value / step) * step;
  return Math.max(minVal, Math.min(maxVal, snapped));
}

/** Count non-zero pixels above `threshold` in an alpha buffer. */
export function countMaskedPixels(alpha: Uint8Array, threshold = 8): number {
  let count = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] >= threshold) count++;
  }
  return count;
}

/** Bounding box of pixels >= `threshold` in an alpha buffer. Returns null if empty. */
export function computeMaskBoundsFromAlpha(
  alpha: Uint8Array,
  width: number,
  height: number,
  threshold = 8,
): MaskBounds | null {
  if (width <= 0 || height <= 0 || alpha.length < width * height) return null;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let pixelCount = 0;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (alpha[rowOffset + x] >= threshold) {
        pixelCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (pixelCount === 0 || maxX < minX || maxY < minY) return null;
  return { minX, minY, maxX, maxY, pixelCount };
}

/**
 * Exact separable 1D max filter (square structuring element of radius `radius`)
 * using an O(1)-per-pixel monotonic deque restricted strictly to the painted
 * mask ROI expanded by `radius`. Identical output to full-canvas brute-force
 * max, orders of magnitude faster on 1760×2368+ canvases.
 */
export function dilateAlphaMask(
  alpha: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0 || width <= 0 || height <= 0) return new Uint8Array(alpha);

  const bounds = computeMaskBoundsFromAlpha(alpha, width, height, 1);
  if (!bounds) return new Uint8Array(width * height);

  const x0 = Math.max(0, bounds.minX - r);
  const y0 = Math.max(0, bounds.minY - r);
  const x1 = Math.min(width - 1, bounds.maxX + r);
  const y1 = Math.min(height - 1, bounds.maxY + r);
  const roiW = x1 - x0 + 1;
  const roiH = y1 - y0 + 1;

  // Monotonic decreasing deque indices
  const maxDim = Math.max(roiW, roiH);
  const dq = new Int32Array(maxDim);

  // Horizontal pass on rows that can contribute vertically [y0..y1]
  const srcY0 = Math.max(0, bounds.minY);
  const srcY1 = Math.min(height - 1, bounds.maxY);
  const horiz = new Uint8Array(roiW * roiH);

  for (let y = srcY0; y <= srcY1; y++) {
    const row = y * width;
    const hRow = (y - y0) * roiW;
    let head = 0;
    let tail = 0;
    let pushIdx = 0;

    // Pre-fill window [0 .. min(roiW - 1, r)]
    const initEnd = Math.min(roiW - 1, r);
    for (; pushIdx <= initEnd; pushIdx++) {
      const val = alpha[row + x0 + pushIdx];
      while (tail > head && alpha[row + x0 + dq[tail - 1]] <= val) tail--;
      dq[tail++] = pushIdx;
    }

    for (let rx = 0; rx < roiW; rx++) {
      const right = Math.min(roiW - 1, rx + r);
      while (pushIdx <= right) {
        const val = alpha[row + x0 + pushIdx];
        while (tail > head && alpha[row + x0 + dq[tail - 1]] <= val) tail--;
        dq[tail++] = pushIdx;
        pushIdx++;
      }
      const left = rx - r;
      while (head < tail && dq[head] < left) head++;
      horiz[hRow + rx] = alpha[row + x0 + dq[head]];
    }
  }

  // Vertical pass writing directly into full-size output within ROI
  const out = new Uint8Array(width * height);
  for (let rx = 0; rx < roiW; rx++) {
    const gx = x0 + rx;
    let head = 0;
    let tail = 0;
    let pushIdx = 0;

    const initEnd = Math.min(roiH - 1, r);
    for (; pushIdx <= initEnd; pushIdx++) {
      const val = horiz[pushIdx * roiW + rx];
      while (tail > head && horiz[dq[tail - 1] * roiW + rx] <= val) tail--;
      dq[tail++] = pushIdx;
    }

    for (let ry = 0; ry < roiH; ry++) {
      const right = Math.min(roiH - 1, ry + r);
      while (pushIdx <= right) {
        const val = horiz[pushIdx * roiW + rx];
        while (tail > head && horiz[dq[tail - 1] * roiW + rx] <= val) tail--;
        dq[tail++] = pushIdx;
        pushIdx++;
      }
      const left = ry - r;
      while (head < tail && dq[head] < left) head++;
      const m = horiz[dq[head] * roiW + rx];
      if (m > 0) out[(y0 + ry) * width + gx] = m;
    }
  }
  return out;
}

function boxBlurPass(
  src: Uint8Array,
  dst: Uint8Array,
  tmp: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(1, radius);
  const windowSize = r * 2 + 1;

  // Horizontal pass with running sum (edge-clamped)
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = src[row] * (r + 1);
    for (let kx = 1; kx <= r; kx++) {
      sum += src[row + Math.min(width - 1, kx)];
    }
    for (let x = 0; x < width; x++) {
      tmp[row + x] = Math.round(sum / windowSize);
      const addX = Math.min(width - 1, x + r + 1);
      const subX = Math.max(0, x - r);
      sum += src[row + addX] - src[row + subX];
    }
  }

  // Vertical pass with running sum (edge-clamped)
  for (let x = 0; x < width; x++) {
    let sum = tmp[x] * (r + 1);
    for (let ky = 1; ky <= r; ky++) {
      sum += tmp[Math.min(height - 1, ky) * width + x];
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = Math.round(sum / windowSize);
      const addY = Math.min(height - 1, y + r + 1);
      const subY = Math.max(0, y - r);
      sum += tmp[addY * width + x] - tmp[subY * width + x];
    }
  }
}

/**
 * 3-pass separable box blur approximating a Gaussian feather of radius `radius`,
 * restricted strictly to the painted mask ROI expanded by `passR * 3 + 1`.
 */
export function blurAlphaMask(
  alpha: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0 || width <= 0 || height <= 0) return new Uint8Array(alpha);

  const bounds = computeMaskBoundsFromAlpha(alpha, width, height, 1);
  if (!bounds) return new Uint8Array(width * height);

  // Split total blur radius across 3 box passes (~sqrt(3) per pass)
  const passR = Math.max(1, Math.round(r / 2));
  const margin = passR * 3 + 1;
  const x0 = Math.max(0, bounds.minX - margin);
  const y0 = Math.max(0, bounds.minY - margin);
  const x1 = Math.min(width - 1, bounds.maxX + margin);
  const y1 = Math.min(height - 1, bounds.maxY + margin);
  const roiW = x1 - x0 + 1;
  const roiH = y1 - y0 + 1;

  let cur = new Uint8Array(roiW * roiH);
  for (let ry = 0; ry < roiH; ry++) {
    const srcStart = (y0 + ry) * width + x0;
    cur.set(alpha.subarray(srcStart, srcStart + roiW), ry * roiW);
  }
  let next = new Uint8Array(roiW * roiH);
  const tmp = new Uint8Array(roiW * roiH);

  for (let pass = 0; pass < 3; pass++) {
    boxBlurPass(cur, next, tmp, roiW, roiH, passR);
    const swap = cur;
    cur = next;
    next = swap;
  }

  const out = new Uint8Array(width * height);
  for (let ry = 0; ry < roiH; ry++) {
    out.set(cur.subarray(ry * roiW, (ry + 1) * roiW), (y0 + ry) * width + x0);
  }
  return out;
}

/**
 * Plan a Neo-Forge / A1111 "Only masked" crop + resize around the mask bounds:
 * 1) Expand mask bounds by `padding` px on all four sides, clamped to canvas.
 * 2) Enforce `minCropSize` around crop center (clamped to canvas) so tiny masks
 *    still include enough surrounding context.
 * 3) Scale the crop box preserving aspect ratio so the longer side matches
 *    `targetSize`, snapped cleanly to `align`-pixel latent grid multiples.
 */
export function planMaskedCrop(
  bounds: MaskBounds,
  canvasWidth: number,
  canvasHeight: number,
  opts: PlanMaskedCropOptions,
): CropPlan {
  const fullW = Math.max(1, Math.round(canvasWidth));
  const fullH = Math.max(1, Math.round(canvasHeight));
  const align = Math.max(8, Math.round(opts.align ?? 16));
  const padding = Math.max(0, Math.round(opts.padding));
  const minCrop = Math.max(16, Math.round(opts.minCropSize ?? 64));
  const requestedTarget = clampInt(opts.targetSize, 64, 2048);

  let x1 = Math.max(0, bounds.minX - padding);
  let y1 = Math.max(0, bounds.minY - padding);
  let x2 = Math.min(fullW, bounds.maxX + 1 + padding);
  let y2 = Math.min(fullH, bounds.maxY + 1 + padding);

  const effMinW = Math.min(fullW, minCrop);
  const effMinH = Math.min(fullH, minCrop);

  if (x2 - x1 < effMinW) {
    const cx = (x1 + x2) / 2;
    x1 = Math.max(0, Math.floor(cx - effMinW / 2));
    x2 = Math.min(fullW, x1 + effMinW);
    if (x2 - x1 < effMinW) x1 = Math.max(0, x2 - effMinW);
  }
  if (y2 - y1 < effMinH) {
    const cy = (y1 + y2) / 2;
    y1 = Math.max(0, Math.floor(cy - effMinH / 2));
    y2 = Math.min(fullH, y1 + effMinH);
    if (y2 - y1 < effMinH) y1 = Math.max(0, y2 - effMinH);
  }

  const cropW = Math.max(1, x2 - x1);
  const cropH = Math.max(1, y2 - y1);

  const longest = Math.max(cropW, cropH);
  const scale = requestedTarget / longest;
  const minDim = Math.max(align * 4, 64);
  const targetW = snapDimension(cropW * scale, align, minDim, 2048);
  const targetH = snapDimension(cropH * scale, align, minDim, 2048);

  const isCropped = x1 > 0 || y1 > 0 || cropW < fullW || cropH < fullH;

  return {
    cropX: x1,
    cropY: y1,
    cropW,
    cropH,
    targetW,
    targetH,
    fullW,
    fullH,
    isCropped,
  };
}

/** Plan a full-canvas ("Whole picture") pass snapped to latent grid multiples. */
export function planWholeCanvasCrop(
  canvasWidth: number,
  canvasHeight: number,
  align = 8,
): CropPlan {
  const fullW = Math.max(1, Math.round(canvasWidth));
  const fullH = Math.max(1, Math.round(canvasHeight));
  const minDim = Math.max(align, 64);
  return {
    cropX: 0,
    cropY: 0,
    cropW: fullW,
    cropH: fullH,
    targetW: snapDimension(fullW, align, minDim, 4096),
    targetH: snapDimension(fullH, align, minDim, 4096),
    fullW,
    fullH,
    isCropped: false,
  };
}

export function intersectAlphaMasks(a: Uint8Array, b: Uint8Array): Uint8Array {
  const len = Math.min(a.length, b.length);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.min(a[i], b[i]);
  }
  return out;
}

export function subtractAlphaMasks(base: Uint8Array, sub: Uint8Array): Uint8Array {
  const len = base.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const s = i < sub.length ? sub[i] : 0;
    out[i] = s >= 128 ? 0 : Math.max(0, base[i] - s);
  }
  return out;
}

export function unionAlphaMasks(masks: readonly Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (const mask of masks) {
    const len = Math.min(length, mask.length);
    for (let i = 0; i < len; i++) {
      if (mask[i] > out[i]) out[i] = mask[i];
    }
  }
  return out;
}

export function cropAlphaBuffer(
  alpha: Uint8Array,
  fullW: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
): Uint8Array {
  const out = new Uint8Array(cropW * cropH);
  for (let y = 0; y < cropH; y++) {
    const srcStart = (cropY + y) * fullW + cropX;
    out.set(alpha.subarray(srcStart, srcStart + cropW), y * cropW);
  }
  return out;
}

/** Extract binary/soft alpha buffer from a canvas (thresholds faint brush fringes cleanly). */
export function extractAlphaFromCanvas(
  source: HTMLCanvasElement,
  threshold = 8,
): Uint8Array {
  const ctx = source.getContext("2d");
  if (!ctx) return new Uint8Array(source.width * source.height);
  const data = ctx.getImageData(0, 0, source.width, source.height).data;
  const out = new Uint8Array(source.width * source.height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = data[i + 3] >= threshold ? 255 : 0;
  }
  return out;
}

export function alphaToWhiteOnBlackCanvas(
  alpha: Uint8Array,
  width: number,
  height: number,
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d")!;
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;
  for (let i = 0, p = 0; p < alpha.length; i += 4, p++) {
    const v = alpha[p];
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
    px[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

export function alphaToAlphaMaskCanvas(
  alpha: Uint8Array,
  width: number,
  height: number,
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d")!;
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;
  for (let i = 0, p = 0; p < alpha.length; i += 4, p++) {
    px[i] = 255;
    px[i + 1] = 255;
    px[i + 2] = 255;
    px[i + 3] = alpha[p];
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

/**
 * Multi-step high-quality crop & resize. Uses progressive 0.5x mipmapping when
 * downscaling by >2x so fine textures don't alias or shimmer on stitch-back.
 */
export function highQualityResizeCanvas(
  source: HTMLCanvasElement | HTMLImageElement,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): HTMLCanvasElement {
  // First isolate the exact source crop rectangle
  let cur = document.createElement("canvas");
  cur.width = Math.max(1, Math.round(srcW));
  cur.height = Math.max(1, Math.round(srcH));
  let curCtx = cur.getContext("2d")!;
  curCtx.imageSmoothingEnabled = true;
  curCtx.imageSmoothingQuality = "high";
  curCtx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, cur.width, cur.height);

  if (cur.width === dstW && cur.height === dstH) {
    return cur;
  }

  // Halve progressively while more than 2x larger than destination
  while (cur.width * 0.5 > dstW && cur.height * 0.5 > dstH) {
    const nextW = Math.max(dstW, Math.round(cur.width * 0.5));
    const nextH = Math.max(dstH, Math.round(cur.height * 0.5));
    const step = document.createElement("canvas");
    step.width = nextW;
    step.height = nextH;
    const sctx = step.getContext("2d")!;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(cur, 0, 0, nextW, nextH);
    releaseCanvas(cur);
    cur = step;
  }

  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(dstW));
  out.height = Math.max(1, Math.round(dstH));
  const outCtx = out.getContext("2d")!;
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = "high";
  outCtx.drawImage(cur, 0, 0, out.width, out.height);
  releaseCanvas(cur);
  return out;
}

export async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error("Failed to encode canvas PNG"));
      else resolve(blob);
    }, "image/png");
  });
}

/**
 * Fast high-quality WebP preview encoder (3–5x faster and far smaller than
 * lossless PNG in WebKitGTK on large canvases), falling back to PNG if WebP
 * encoding isn't supported.
 */
export async function canvasToFastPreviewBlob(
  canvas: HTMLCanvasElement,
  quality = 0.94,
): Promise<Blob> {
  const webp = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/webp", quality);
  });
  if (webp && webp.type === "image/webp") return webp;
  return canvasToPngBlob(canvas);
}

export async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await canvasToPngBlob(canvas);
  return new Uint8Array(await blob.arrayBuffer());
}

export async function loadImageFromBytes(bytes: number[] | Uint8Array): Promise<HTMLImageElement> {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const blob = new Blob([arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer], {
    type: "image/png",
  });
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to decode image bytes"));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareInpaintStepBuffers(opts: {
  baseCanvas: HTMLCanvasElement;
  rawMaskAlpha: Uint8Array;
  width: number;
  height: number;
  growMaskBy: number;
  maskBlur: number;
  inpaintArea: InpaintAreaMode;
  onlyMaskedPadding: number;
  cropTargetSize: number;
  controlnetCanvas?: HTMLCanvasElement | null;
}): Promise<PreparedStepBuffers> {
  const {
    baseCanvas,
    rawMaskAlpha,
    width,
    height,
    growMaskBy,
    maskBlur,
    inpaintArea,
    onlyMaskedPadding,
    cropTargetSize,
    controlnetCanvas,
  } = opts;

  const dilated = dilateAlphaMask(rawMaskAlpha, width, height, growMaskBy);
  const bounds = computeMaskBoundsFromAlpha(dilated, width, height, 8);
  if (!bounds) {
    throw new Error("Inpaint mask has no painted pixels");
  }

  const cropPlan =
    inpaintArea === "only_masked"
      ? planMaskedCrop(bounds, width, height, {
          padding: onlyMaskedPadding,
          targetSize: cropTargetSize,
          align: 16,
          minCropSize: 64,
        })
      : planWholeCanvasCrop(width, height, 8);

  await yieldToMainThread();
  const blendAlphaFull = blurAlphaMask(dilated, width, height, maskBlur);
  const blendAlphaCrop = cropPlan.isCropped
    ? cropAlphaBuffer(
        blendAlphaFull,
        width,
        cropPlan.cropX,
        cropPlan.cropY,
        cropPlan.cropW,
        cropPlan.cropH,
      )
    : blendAlphaFull;

  await yieldToMainThread();
  const inputResized = highQualityResizeCanvas(
    baseCanvas,
    cropPlan.cropX,
    cropPlan.cropY,
    cropPlan.cropW,
    cropPlan.cropH,
    cropPlan.targetW,
    cropPlan.targetH,
  );

  const maskFullOrCropCanvas = alphaToWhiteOnBlackCanvas(
    blendAlphaCrop,
    cropPlan.cropW,
    cropPlan.cropH,
  );
  const maskResized = highQualityResizeCanvas(
    maskFullOrCropCanvas,
    0,
    0,
    cropPlan.cropW,
    cropPlan.cropH,
    cropPlan.targetW,
    cropPlan.targetH,
  );
  releaseCanvas(maskFullOrCropCanvas);

  let controlnetPngBytes: Uint8Array | null = null;
  if (controlnetCanvas) {
    const cnResized = highQualityResizeCanvas(
      controlnetCanvas,
      cropPlan.cropX,
      cropPlan.cropY,
      cropPlan.cropW,
      cropPlan.cropH,
      cropPlan.targetW,
      cropPlan.targetH,
    );
    controlnetPngBytes = await canvasToPngBytes(cnResized);
    releaseCanvas(cnResized);
  }

  await yieldToMainThread();
  const [inputPngBytes, maskPngBytes] = await Promise.all([
    canvasToPngBytes(inputResized),
    canvasToPngBytes(maskResized),
  ]);
  releaseCanvas(inputResized);
  releaseCanvas(maskResized);

  return {
    cropPlan,
    blendAlphaFull,
    blendAlphaCrop,
    inputPngBytes,
    maskPngBytes,
    controlnetPngBytes,
  };
}

/**
 * Downscale a generated crop/image back to `(cropW, cropH)` and composite it
 * smoothly over `baseCanvas` using `blendAlphaCrop` (Neo-Forge/A1111 stitch-back).
 */
export function stitchInpaintOutput(opts: {
  baseCanvas: HTMLCanvasElement;
  generatedImg: HTMLImageElement;
  cropPlan: CropPlan;
  blendAlphaCrop: Uint8Array;
  preserveUnmasked: boolean;
}): StitchedInpaintOutput {
  const { baseCanvas, generatedImg, cropPlan, blendAlphaCrop, preserveUnmasked } = opts;

  const genW = generatedImg.naturalWidth || cropPlan.targetW;
  const genH = generatedImg.naturalHeight || cropPlan.targetH;

  const downscaledPatch = highQualityResizeCanvas(
    generatedImg,
    0,
    0,
    genW,
    genH,
    cropPlan.cropW,
    cropPlan.cropH,
  );

  const patchCanvas = document.createElement("canvas");
  patchCanvas.width = cropPlan.fullW;
  patchCanvas.height = cropPlan.fullH;
  const pCtx = patchCanvas.getContext("2d")!;
  pCtx.drawImage(downscaledPatch, cropPlan.cropX, cropPlan.cropY, cropPlan.cropW, cropPlan.cropH);

  // Feather-clip patchCanvas to the exact masked region
  const alphaClipCanvas = document.createElement("canvas");
  alphaClipCanvas.width = cropPlan.fullW;
  alphaClipCanvas.height = cropPlan.fullH;
  const aCtx = alphaClipCanvas.getContext("2d")!;
  const alphaMaskSmall = alphaToAlphaMaskCanvas(blendAlphaCrop, cropPlan.cropW, cropPlan.cropH);
  aCtx.drawImage(alphaMaskSmall, cropPlan.cropX, cropPlan.cropY);
  releaseCanvas(alphaMaskSmall);

  pCtx.globalCompositeOperation = "destination-in";
  pCtx.drawImage(alphaClipCanvas, 0, 0);
  pCtx.globalCompositeOperation = "source-over";
  releaseCanvas(alphaClipCanvas);

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = cropPlan.fullW;
  fullCanvas.height = cropPlan.fullH;
  const fCtx = fullCanvas.getContext("2d")!;

  if (preserveUnmasked || cropPlan.isCropped) {
    fCtx.drawImage(baseCanvas, 0, 0, cropPlan.fullW, cropPlan.fullH);
    fCtx.drawImage(patchCanvas, 0, 0);
  } else {
    fCtx.drawImage(downscaledPatch, 0, 0, cropPlan.fullW, cropPlan.fullH);
  }
  releaseCanvas(downscaledPatch);

  return { fullCanvas, patchCanvas };
}
