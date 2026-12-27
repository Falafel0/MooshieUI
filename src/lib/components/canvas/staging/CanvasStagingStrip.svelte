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

  const showStagedBar = $derived(
    generation.mode === "inpainting"
      ? canvas.canUndoInpaintBase || canvas.stagingImages.length > 0
      : Boolean(canvas.currentPreparedInputImage),
  );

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
      generation.mode = "inpainting";
      progress.setLastOutputForMode("inpainting", null);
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
  {#if showStagedBar}
    <div class="flex items-center gap-2">
      {#if canvas.resettableInpaintPreviewImage}
        <img
          src={canvas.resettableInpaintPreviewImage}
          alt={locale.t("canvas.staged_alt")}
          class="w-8 h-8 rounded border border-neutral-700 object-cover shrink-0"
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
            class="text-[11px] px-2 py-1 rounded-md border border-neutral-700 text-neutral-300 hover:border-indigo-500 hover:text-indigo-200 transition-colors"
            title={locale.t("canvas.undo_inpaint")}
          >
            {locale.t("canvas.undo_inpaint")}
          </button>
        {/if}
        {#if generation.mode === "inpainting" && canvas.preparedInpaintPreviewUrl}
          <button
            type="button"
            onclick={() => canvas.restoreOriginalInpaintSource()}
            class="text-[11px] px-2 py-1 rounded-md border border-neutral-700 text-neutral-300 hover:border-amber-500 hover:text-amber-200 transition-colors"
            title={locale.t("canvas.revert_base_tip")}
          >
            {locale.t("canvas.revert_base")}
          </button>
        {/if}
        {#if canvas.stagingImages.length > 0 || (generation.mode !== "inpainting" && canvas.currentPreparedInputImage)}
          <button
            type="button"
            onclick={() => canvas.clearPreparedInputs()}
            class="text-[11px] px-2 py-1 rounded-md border border-neutral-700 text-neutral-300 hover:border-red-500 hover:text-red-300 transition-colors"
            title={locale.t("canvas.clear_staged_tip")}
          >
            {locale.t("canvas.clear_staged")}
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <div class="flex items-center gap-2 overflow-x-auto">
    {#if editSessionImages.length === 0}
      <span class="text-[11px] text-neutral-500">{locale.t("bottom_panel.no_images")}</span>
    {:else}
      {#each editSessionImages as image (image.filename)}
        <button
          type="button"
          class="shrink-0 w-11 h-11 rounded-md border overflow-hidden transition-colors {selectingFilename === image.filename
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
