<script lang="ts">
  import { canvas } from "../../../stores/canvas.svelte.js";
  import { generation } from "../../../stores/generation.svelte.js";
  import { progress } from "../../../stores/progress.svelte.js";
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

  let selectingFilename = $state<string | null>(null);

  async function selectEditSource(image: OutputImage) {
    try {
      selectingFilename = image.filename;
      const prepared = await prepareOutputImageForEditMode(image, "inpainting");
      const normalized = prepared.normalized;
      if (!normalized) return;

      const response = await uploadImageBytes(
        prepared.uploadBytes,
        prepared.uploadFilename,
        generation.isNovelAi || generation.isComfyPartner,
      );
      generation.inputImage = response.name;
      generation.mode = "inpainting";
      progress.setLastOutputForMode("inpainting", null);
      canvas.setInpaintDrawMode("mask");
      canvas.clearMask();
      canvas.clearStaging();
      canvas.setInpaintOriginalSource({
        previewUrl: normalized.previewUrl,
        width: normalized.width,
        height: normalized.height,
        uploadedInputName: response.name,
      });
      generation.width = normalized.width;
      generation.height = normalized.height;
      canvas.isCanvasMode = true;
    } catch (e) {
      console.error("Failed to select edit source:", e);
    } finally {
      selectingFilename = null;
    }
  }
</script>

<div class="border-t border-neutral-800 bg-neutral-900/70 px-3 py-2 space-y-2">
  {#if canvas.hasActiveOrDeferredResults}
    <div class="rounded-lg border border-neutral-800 bg-neutral-950/60 p-2 space-y-1.5">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-medium text-neutral-300">
          {locale.t("canvas.result.tray_title")}
          {#if canvas.deferredResults.length > 0}
            <span class="ml-1 px-1.5 py-0.2 rounded-full bg-neutral-800 text-[10px] text-neutral-400 tabular-nums">
              {canvas.deferredResults.length}
            </span>
          {/if}
        </span>
        {#if canvas.deferredResults.length > 0}
          <button
            type="button"
            onclick={() => canvas.clearDeferredResults()}
            class="text-[10px] text-neutral-400 hover:text-red-300 transition-colors"
          >
            {locale.t("canvas.result.clear_all_deferred")}
          </button>
        {/if}
      </div>

      <div class="flex gap-2 overflow-x-auto pb-0.5">
        {#if canvas.pendingResult}
          {@const p = canvas.pendingResult}
          {@const isSelected = !canvas.previewingDeferredId}
          <div
            class="shrink-0 flex items-center gap-1.5 rounded border p-1 transition-colors {isSelected
              ? 'border-emerald-500/80 bg-emerald-950/20'
              : 'border-neutral-700 bg-neutral-900/80'}"
          >
            <button
              type="button"
              onclick={() => canvas.previewDeferredResult(null)}
              class="w-11 h-11 rounded overflow-hidden border border-neutral-700 shrink-0"
              title={p.label}
            >
              <img src={p.fullPreviewUrl} alt={p.label} class="w-full h-full object-cover" />
            </button>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] text-emerald-300 font-medium truncate max-w-24">{locale.t("canvas.result.current_badge")}</span>
              <div class="flex items-center gap-1">
                {#if p.patchPreviewUrl}
                  <button
                    type="button"
                    onclick={() => canvas.acceptInpaintResult("patch", p.id)}
                    class="px-1.5 py-0.5 rounded bg-emerald-600/30 hover:bg-emerald-600/50 text-[9px] text-emerald-100"
                    title={locale.t("canvas.result.accept_patch_tip")}
                  >
                    {locale.t("canvas.result.patch_short")}
                  </button>
                {/if}
                <button
                  type="button"
                  onclick={() => canvas.acceptInpaintResult("raster", p.id)}
                  class="px-1.5 py-0.5 rounded bg-indigo-600/30 hover:bg-indigo-600/50 text-[9px] text-indigo-100"
                  title={locale.t("canvas.result.accept_raster_tip")}
                >
                  {locale.t("canvas.result.raster_short")}
                </button>
                <button
                  type="button"
                  onclick={() => canvas.deferInpaintResult()}
                  class="px-1.5 py-0.5 rounded bg-amber-600/25 hover:bg-amber-600/45 text-[9px] text-amber-200"
                  title={locale.t("canvas.result.defer_tip")}
                >
                  {locale.t("canvas.result.defer")}
                </button>
                <button
                  type="button"
                  onclick={() => canvas.discardPendingResult()}
                  class="px-1 py-0.5 rounded text-[10px] text-neutral-400 hover:text-red-300"
                  title={locale.t("canvas.result.clear_tip")}
                >
                  &times;
                </button>
              </div>
            </div>
          </div>
        {/if}

        {#each canvas.deferredResults as item, idx (item.id)}
          {@const isPreviewing = canvas.previewingDeferredId === item.id}
          <div
            class="shrink-0 flex items-center gap-1.5 rounded border p-1 transition-colors {isPreviewing
              ? 'border-amber-400 bg-amber-950/25'
              : 'border-neutral-700 bg-neutral-900/70 hover:border-neutral-500'}"
          >
            <button
              type="button"
              onclick={() => canvas.previewDeferredResult(item.id)}
              class="w-11 h-11 rounded overflow-hidden border border-neutral-700 shrink-0"
              title={item.label}
            >
              <img src={item.fullPreviewUrl} alt={item.label} class="w-full h-full object-cover" />
            </button>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] text-neutral-300 truncate max-w-24">
                #{idx + 1} · {item.label}
              </span>
              <div class="flex items-center gap-1">
                {#if item.patchPreviewUrl}
                  <button
                    type="button"
                    onclick={() => canvas.acceptInpaintResult("patch", item.id)}
                    class="px-1.5 py-0.5 rounded bg-emerald-600/30 hover:bg-emerald-600/50 text-[9px] text-emerald-100"
                    title={locale.t("canvas.result.accept_patch_tip")}
                  >
                    {locale.t("canvas.result.patch_short")}
                  </button>
                {/if}
                <button
                  type="button"
                  onclick={() => canvas.acceptInpaintResult("raster", item.id)}
                  class="px-1.5 py-0.5 rounded bg-indigo-600/30 hover:bg-indigo-600/50 text-[9px] text-indigo-100"
                  title={locale.t("canvas.result.accept_raster_tip")}
                >
                  {locale.t("canvas.result.raster_short")}
                </button>
                <button
                  type="button"
                  onclick={() => canvas.removeDeferredResult(item.id)}
                  class="px-1 py-0.5 rounded text-[10px] text-neutral-400 hover:text-red-300"
                  title={locale.t("common.remove")}
                >
                  &times;
                </button>
              </div>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  <div class="flex items-center gap-2">
    {#if generation.mode === "inpainting" ? canvas.hasResettableInpaintSource : canvas.currentPreparedInputImage}
      <img
        src={generation.mode === "inpainting" ? canvas.resettableInpaintPreviewImage : canvas.currentPreparedInputImage}
        alt={locale.t("canvas.staged_alt")}
        class="w-9 h-9 rounded border border-neutral-700 object-cover"
      />
      <span class="text-[11px] text-neutral-400">{locale.t('generation.image.staged_active')}</span>
      <div class="ml-auto flex items-center gap-1">
        {#if canvas.canUndoInpaintBase}
          <button
            onclick={() => canvas.undoInpaintBase()}
            class="text-[11px] px-2 py-1 rounded border border-neutral-700 text-neutral-300 hover:border-indigo-500 hover:text-indigo-300"
            title={locale.t('canvas.undo_inpaint')}
          >
            {locale.t('canvas.undo_inpaint')}
          </button>
        {/if}
        <button
          onclick={() => canvas.clearPreparedInputs()}
          class="text-[11px] px-2 py-1 rounded border border-neutral-700 text-neutral-300 hover:border-red-500 hover:text-red-300"
          title={locale.t('canvas.clear_all_title')}
        >
          {locale.t('canvas.clear_all')}
        </button>
      </div>
    {:else}
      <span class="text-[11px] text-neutral-500">{locale.t('canvas.no_staged')}</span>
    {/if}
  </div>

  <div class="flex gap-2 overflow-x-auto">
    {#if editSessionImages.length === 0}
      <span class="text-[11px] text-neutral-500">{locale.t('bottom_panel.no_images')}</span>
    {:else}
      {#each editSessionImages as image}
        <button
          class="shrink-0 w-12 h-12 rounded border overflow-hidden transition-colors {selectingFilename === image.filename
            ? 'border-indigo-400'
            : 'border-neutral-700 hover:border-indigo-500'}"
          onclick={() => void selectEditSource(image)}
          title={image.filename}
        >
          <img src={image.url} alt={image.filename} class="w-full h-full object-cover" />
        </button>
      {/each}
    {/if}
  </div>
</div>
