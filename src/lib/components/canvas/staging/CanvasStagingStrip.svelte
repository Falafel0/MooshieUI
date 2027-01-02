<script lang="ts">
  import { canvas } from "../../../stores/canvas.svelte.js";
  import { generation } from "../../../stores/generation.svelte.js";
  import { locale } from "../../../stores/locale.svelte.js";
  import { gallery } from "../../../stores/gallery.svelte.js";
  import { uploadImageBytes } from "../../../utils/api.js";
  import { prepareOutputImageForEditMode } from "../../../utils/editImagePreparation.js";
  import type { OutputImage } from "../../../types/index.js";

  const editSessionImages = $derived(
    gallery.sessionImages.filter(
      (image) => image.generation_mode === "img2img" || image.generation_mode === "inpainting",
    ),
  );

  let collapsed = $state(false);
  let selectedFilename = $state<string | null>(null);
  let busyAction = $state<string | null>(null);

  const selectedImage = $derived(
    selectedFilename
      ? (editSessionImages.find((img) => img.filename === selectedFilename) ?? null)
      : null,
  );
  const selectedIndex = $derived(
    selectedImage
      ? editSessionImages.findIndex((img) => img.filename === selectedImage.filename)
      : -1,
  );

  const showStagedBar = $derived(
    generation.mode === "inpainting"
      ? canvas.canUndoInpaintBase || canvas.stagingImages.length > 0
      : Boolean(canvas.currentPreparedInputImage),
  );

  const hasContent = $derived(showStagedBar || editSessionImages.length > 0);

  function formatTime(ms: number | undefined): string {
    if (!ms) return "";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatSeed(image: OutputImage): string {
    const raw = image.metadata?.seed;
    return raw ? String(raw).trim() : "";
  }

  function formatThumbLabel(image: OutputImage, idx: number): string {
    const parts = [`#${idx + 1}`];
    const seed = formatSeed(image);
    if (seed) parts.push(seed);
    const t = formatTime(image.generated_at_ms);
    if (t) parts.push(t);
    return parts.join(" · ");
  }

  function toggleSelect(image: OutputImage) {
    selectedFilename = selectedFilename === image.filename ? null : image.filename;
  }

  function previewOnCanvas(image: OutputImage, idx: number) {
    if (!image.url) return;
    const existing = canvas.resultQueue.find((r) => r.fullPreviewUrl === image.url);
    if (existing) {
      canvas.selectInpaintResult(existing.id);
      selectedFilename = null;
      return;
    }
    const candidate = canvas.enqueueInpaintResult({
      fullPreviewUrl: image.url,
      patchPreviewUrl: null,
      fullUploadedName: null,
      width: canvas.canvasWidth,
      height: canvas.canvasHeight,
      label: formatThumbLabel(image, idx),
      sourceLayerIds: [],
      owned: false,
      seed: formatSeed(image) || undefined,
    });
    canvas.selectInpaintResult(candidate.id);
    selectedFilename = null;
  }

  function addAsLayer(image: OutputImage) {
    if (!image.url) return;
    const count =
      canvas.layers.filter((l) => l.type === "raster" && !l.rasterSettings?.isBase).length + 1;
    canvas.addRasterLayerFromImage(image.url, {
      name: locale.t("canvas.session.layer_name", { n: String(count) }),
      owned: false,
    });
    selectedFilename = null;
  }

  async function setAsBase(image: OutputImage) {
    if (busyAction) return;
    busyAction = image.filename;
    try {
      const prepared = await prepareOutputImageForEditMode(image, "inpainting");
      const normalized = prepared.normalized;
      if (!normalized) return;

      const response = await uploadImageBytes(
        prepared.uploadBytes,
        prepared.uploadFilename,
        generation.isNovelAi || generation.isComfyPartner,
      );
      canvas.setPreparedInpaintOverride({
        previewUrl: normalized.previewUrl,
        width: normalized.width,
        height: normalized.height,
        uploadedInputName: response.name,
        owned: true,
      });
      selectedFilename = null;
    } catch (e) {
      console.error("Failed to set session image as Base Image:", e);
      gallery.showToast(locale.t("gallery.toast.failed_load"), "error");
    } finally {
      busyAction = null;
    }
  }
</script>

{#if hasContent}
  <div class="border-t border-neutral-800 bg-neutral-900/80 px-3 py-1.5 space-y-1.5">
    {#if showStagedBar}
      <div class="flex items-center gap-2">
        {#if canvas.resettableInpaintPreviewImage}
          <img
            src={canvas.resettableInpaintPreviewImage}
            alt={locale.t("canvas.staged_alt")}
            class="w-7 h-7 rounded border border-neutral-700 object-cover shrink-0"
          />
        {/if}
        <span class="text-[11px] text-neutral-400 truncate">
          {generation.mode === "inpainting"
            ? locale.t("canvas.base_override_active")
            : locale.t("generation.image.staged_active")}
        </span>
        <div class="ml-auto flex items-center gap-1.5 shrink-0">
          {#if canvas.canUndoInpaintBase}
            <button
              type="button"
              onclick={() => canvas.undoInpaintBase()}
              class="text-[11px] px-2 py-0.5 rounded-md border border-neutral-700 text-neutral-300 hover:border-indigo-500 hover:text-indigo-200 transition-colors"
              title={locale.t("canvas.undo_inpaint")}
            >
              {locale.t("canvas.undo_inpaint")}
            </button>
          {/if}
          {#if generation.mode === "inpainting" && canvas.preparedInpaintPreviewUrl}
            <button
              type="button"
              onclick={() => canvas.restoreOriginalInpaintSource()}
              class="text-[11px] px-2 py-0.5 rounded-md border border-neutral-700 text-neutral-300 hover:border-amber-500 hover:text-amber-200 transition-colors"
              title={locale.t("canvas.revert_base_tip")}
            >
              {locale.t("canvas.revert_base")}
            </button>
          {/if}
          {#if canvas.stagingImages.length > 0 || (generation.mode !== "inpainting" && canvas.currentPreparedInputImage)}
            <button
              type="button"
              onclick={() => canvas.clearPreparedInputs()}
              class="text-[11px] px-2 py-0.5 rounded-md border border-neutral-700 text-neutral-300 hover:border-red-500 hover:text-red-300 transition-colors"
              title={locale.t("canvas.clear_staged_tip")}
            >
              {locale.t("canvas.clear_staged")}
            </button>
          {/if}
        </div>
      </div>
    {/if}

    {#if editSessionImages.length > 0}
      <div class="flex items-center gap-2">
        <button
          type="button"
          onclick={() => {
            collapsed = !collapsed;
            if (collapsed) selectedFilename = null;
          }}
          class="flex items-center gap-1.5 text-[11px] font-medium text-neutral-400 hover:text-neutral-200 transition-colors"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="w-3 h-3 text-neutral-500 transition-transform {collapsed ? '-rotate-90' : ''}"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <span>{locale.t("canvas.session.title")}</span>
          <span class="px-1.5 py-0.2 rounded-full bg-neutral-800 border border-neutral-700/70 text-[10px] font-mono tabular-nums text-neutral-400">
            {editSessionImages.length}
          </span>
        </button>

        {#if !collapsed && !selectedImage}
          <span class="text-[10px] text-neutral-500 truncate">
            {locale.t("canvas.session.click_hint")}
          </span>
        {/if}
      </div>

      {#if !collapsed}
        <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {#each editSessionImages as image, idx (image.filename)}
            {@const isSelected = selectedFilename === image.filename}
            {@const thumbLabel = formatThumbLabel(image, idx)}
            <button
              type="button"
              class="relative shrink-0 w-12 h-12 rounded-md border overflow-hidden transition-colors {isSelected
                ? 'border-indigo-400 ring-1 ring-indigo-400/60'
                : 'border-neutral-700 hover:border-neutral-500'}"
              onclick={() => toggleSelect(image)}
              title={thumbLabel}
              aria-pressed={isSelected}
            >
              <img src={image.url} alt={thumbLabel} class="w-full h-full object-cover" />
              <span class="absolute top-0.5 left-0.5 px-1 rounded bg-black/75 text-[9px] font-mono tabular-nums text-neutral-100 leading-tight">
                #{idx + 1}
              </span>
            </button>
          {/each}
        </div>

        {#if selectedImage}
          <div class="flex flex-wrap items-center gap-1.5 rounded-lg border border-neutral-700/80 bg-neutral-950/90 px-2.5 py-1.5">
            <img
              src={selectedImage.url}
              alt={formatThumbLabel(selectedImage, selectedIndex)}
              class="w-7 h-7 rounded border border-neutral-700 object-cover shrink-0"
            />
            <span class="text-[11px] font-mono text-neutral-300 tabular-nums mr-1">
              {formatThumbLabel(selectedImage, selectedIndex)}
            </span>

            <button
              type="button"
              onclick={() => previewOnCanvas(selectedImage, selectedIndex)}
              class="text-[11px] font-medium px-2 py-0.5 rounded-md border border-sky-500/70 bg-sky-600/20 text-sky-100 hover:bg-sky-600/35 hover:border-sky-400 transition-colors"
            >
              {locale.t("canvas.session.preview")}
            </button>

            <button
              type="button"
              onclick={() => addAsLayer(selectedImage)}
              class="text-[11px] font-medium px-2 py-0.5 rounded-md border border-indigo-500/70 bg-indigo-600/20 text-indigo-100 hover:bg-indigo-600/35 hover:border-indigo-400 transition-colors"
            >
              {locale.t("canvas.session.add_layer")}
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onclick={() => void setAsBase(selectedImage)}
              class="text-[11px] font-medium px-2 py-0.5 rounded-md border border-amber-500/60 bg-amber-600/15 text-amber-100 hover:bg-amber-600/30 hover:border-amber-400 transition-colors disabled:opacity-50"
              title={locale.t("canvas.session.set_base_tip")}
            >
              {locale.t("canvas.session.set_base")}
            </button>

            <button
              type="button"
              onclick={() => (selectedFilename = null)}
              class="ml-auto w-6 h-6 flex items-center justify-center rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
              aria-label={locale.t("common.close")}
              title={locale.t("common.close")}
            >
              ×
            </button>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
{/if}
