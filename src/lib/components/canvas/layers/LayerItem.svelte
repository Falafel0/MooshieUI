<script lang="ts">
  import {
    canvas,
    type CanvasLayer,
    type RasterBlendMode,
  } from "../../../stores/canvas.svelte.js";
  import { canvasHistory } from "../../../stores/canvasHistory.svelte.js";
  import { generation } from "../../../stores/generation.svelte.js";
  import { models } from "../../../stores/models.svelte.js";
  import { locale } from "../../../stores/locale.svelte.js";
  import {
    CONTROLNET_PRESETS,
    getPresetModel,
    getPresetPreprocessor,
  } from "../../../config/controlnet-presets.js";
  import { CONTROLNET_PREPROCESSOR_OPTIONS } from "../../../utils/controlnetIntents.js";
  import { readClipboardImageSafe, uploadImageBytes } from "../../../utils/api.js";
  import {
    MAX_INPUT_PIXELS_INPAINT,
    normalizeGenerationInputBytes,
  } from "../../../utils/editImagePreparation.js";
  import { gallery } from "../../../stores/gallery.svelte.js";

  interface Props {
    layer: CanvasLayer;
  }

  let { layer }: Props = $props();
  let isRenaming = $state(false);
  let renameValue = $state("");
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let baseBusy = $state(false);

  const isBase = $derived(Boolean(layer.rasterSettings?.isBase));
  const isActive = $derived(canvas.activeLayerId === layer.id);
  const isSettingsOpen = $derived(canvas.expandedLayerSettingsId === layer.id);
  const thumb = $derived(
    canvas.layerThumbnails[layer.id] ||
      (isBase ? (layer.rasterSettings?.imageUrl ?? canvas.baseImageUrl ?? "") : ""),
  );
  const canDelete = $derived(canvas.canDeleteLayer(layer.id));
  const canMergeDown = $derived(canvas.canMergeLayerDown(layer.id));
  const sameTypeGroup = $derived(
    canvas.layers
      .filter((l) => l.type === layer.type && !l.rasterSettings?.isBase)
      .sort((a, b) => a.order - b.order),
  );
  const sameTypeIndex = $derived(sameTypeGroup.findIndex((l) => l.id === layer.id));
  const canMoveUp = $derived(sameTypeIndex >= 0 && sameTypeIndex < sameTypeGroup.length - 1);
  const canMoveDown = $derived(sameTypeIndex > 0);

  const layerColor = $derived(
    layer.type === "mask"
      ? (layer.maskSettings?.color ?? canvas.maskOverlayColor)
      : layer.type === "region"
        ? (layer.regionSettings?.color ?? "#f59e0b")
        : null,
  );

  const controlnetModels = $derived(
    generation.isAnima ? models.modelPatches : models.controlnetModels,
  );

  const BLEND_OPTIONS: { value: RasterBlendMode; label: string }[] = [
    { value: "source-over", label: "Normal" },
    { value: "multiply", label: "Multiply" },
    { value: "screen", label: "Screen" },
    { value: "overlay", label: "Overlay" },
    { value: "soft-light", label: "Soft Light" },
    { value: "darken", label: "Darken" },
    { value: "lighten", label: "Lighten" },
    { value: "color", label: "Color" },
  ];

  const CROP_SIZE_PRESETS = [512, 768, 1024, 1280, 1536];

  function startRename() {
    if (isBase) return;
    renameValue = layer.name;
    isRenaming = true;
  }

  function commitRename() {
    if (renameValue.trim()) {
      canvas.renameLayer(layer.id, renameValue.trim());
    }
    isRenaming = false;
  }

  function handleRenameKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") commitRename();
    if (e.key === "Escape") isRenaming = false;
  }

  function triggerImportImage() {
    fileInputEl?.click();
  }

  async function applyBaseImageBytes(bytes: number[] | Uint8Array, filename: string) {
    baseBusy = true;
    try {
      const normalized = await normalizeGenerationInputBytes(
        bytes instanceof Uint8Array ? Array.from(bytes) : bytes,
        filename,
        MAX_INPUT_PIXELS_INPAINT,
      );
      const response = await uploadImageBytes(
        normalized.bytes,
        normalized.filename,
        generation.isNovelAi || generation.isComfyPartner,
      );
      generation.width = normalized.width;
      generation.height = normalized.height;
      canvas.setBaseLayerImage({
        previewUrl: normalized.previewUrl,
        uploadedInputName: response.name,
        width: normalized.width,
        height: normalized.height,
        preserveLayers: true,
        markAsOriginal: true,
      });
    } catch (err) {
      console.error("Failed to update Base Image:", err);
      gallery.showToast(locale.t("generation.toast.failed_drop"), "error");
    } finally {
      baseBusy = false;
    }
  }

  async function handleBasePaste() {
    try {
      const bytes = await readClipboardImageSafe();
      if (!bytes || bytes.length === 0) return;
      await applyBaseImageBytes(bytes, "base_image.png");
    } catch (err) {
      console.error("Failed to paste Base Image:", err);
    }
  }

  function handleBaseClear() {
    canvas.setBaseLayerImage({
      previewUrl: null,
      uploadedInputName: null,
      markAsOriginal: true,
    });
  }

  async function handleImportFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !file.type.startsWith("image/")) return;

    if (isBase) {
      const buf = await file.arrayBuffer();
      await applyBaseImageBytes(new Uint8Array(buf), file.name || "base_image.png");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      if (!dataUrl) return;
      canvasHistory.snapshot(layer.id);
      if (layer.type === "mask") {
        canvas.importImageToLayer(layer.id, dataUrl, {
          replace: true,
          tintAsMaskColor: layer.maskSettings?.color ?? canvas.maskOverlayColor,
        });
      } else if (layer.type === "region") {
        canvas.importImageToLayer(layer.id, dataUrl, {
          replace: true,
          tintAsMaskColor: layer.regionSettings?.color ?? "#f59e0b",
        });
      } else {
        canvas.importImageToLayer(layer.id, dataUrl, { replace: true });
      }
    };
    reader.readAsDataURL(file);
  }

  function applyControlNetPreset(presetId: string) {
    if (!presetId) {
      canvas.updateControlNetSettings(layer.id, { preset: null });
      return;
    }
    const preset = CONTROLNET_PRESETS.find((p) => p.id === presetId);
    const modelEntry = getPresetModel(presetId, generation.modelFamily);
    const prep = getPresetPreprocessor(presetId, generation.modelFamily);
    canvas.updateControlNetSettings(layer.id, {
      preset: presetId,
      controlnetModel: modelEntry?.filename ?? layer.controlnetSettings?.controlnetModel ?? null,
      preprocessor: prep ?? null,
      strength: preset?.defaults?.strength ?? layer.controlnetSettings?.strength ?? 1.0,
      startPercent: preset?.defaults?.startPercent ?? 0,
      endPercent: preset?.defaults?.endPercent ?? 1,
    });
  }
</script>

<input
  bind:this={fileInputEl}
  type="file"
  accept="image/*"
  class="hidden"
  onchange={handleImportFile}
/>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="group rounded-lg transition-colors cursor-pointer border
    {isActive
      ? 'bg-neutral-800/80 border-indigo-500/60'
      : 'bg-neutral-900/40 border-neutral-800/70 hover:bg-neutral-800/50 hover:border-neutral-700/80'}"
  onclick={() => canvas.setActiveLayer(layer.id)}
  ondblclick={startRename}
>
  <div class="flex items-center gap-1.5 px-1.5 py-1.5">
    <!-- Visibility toggle -->
    <button
      onclick={(e) => {
        e.stopPropagation();
        canvas.toggleLayerVisibility(layer.id);
      }}
      class="shrink-0 w-5 h-5 flex items-center justify-center rounded hover:bg-neutral-700 {layer.visible ? 'text-indigo-400' : 'text-neutral-600'}"
      title={layer.visible ? locale.t('canvas.hide_layer') : locale.t('canvas.show_layer')}
    >
      <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        {#if layer.visible}
          <circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />
        {:else}
          <circle cx="12" cy="12" r="6" fill="none" />
        {/if}
      </svg>
    </button>

    <!-- Pixel thumbnail on checkerboard -->
    <div
      class="relative shrink-0 w-8 h-8 rounded overflow-hidden border border-neutral-700/60"
      style="background-color:#262626;background-image:linear-gradient(45deg,#333 25%,transparent 25%),linear-gradient(-45deg,#333 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#333 75%),linear-gradient(-45deg,transparent 75%,#333 75%);background-size:8px 8px;background-position:0 0,0 4px,4px -4px,-4px 0;"
    >
      {#if thumb}
        <img src={thumb} alt="" class="absolute inset-0 w-full h-full object-contain" />
      {/if}
      {#if layerColor}
        <span
          class="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full border border-neutral-950"
          style="background-color: {layerColor}"
        ></span>
      {/if}
    </div>

    <!-- Name + compact status subtitle -->
    <div class="flex-1 min-w-0">
      {#if isRenaming}
        <!-- svelte-ignore a11y_autofocus -->
        <input
          type="text"
          bind:value={renameValue}
          onblur={commitRename}
          onkeydown={handleRenameKeydown}
          onclick={(e) => e.stopPropagation()}
          class="w-full bg-neutral-800 border border-neutral-600 rounded px-1 py-0.5 text-xs text-neutral-200 outline-none focus:border-indigo-500"
          autofocus
        />
      {:else}
        <div class="flex items-center gap-1 min-w-0">
          <span class="truncate text-xs {isActive ? 'text-neutral-100 font-medium' : 'text-neutral-300'}">
            {layer.name}
          </span>
          {#if isBase}
            <span class="shrink-0 px-1 py-0.2 rounded bg-neutral-700/80 text-[9px] font-semibold text-neutral-300">
              {locale.t("canvas.layer.base_badge")}
            </span>
          {/if}
        </div>

        <!-- Subtle summary line per layer type -->
        {#if layer.type === "mask" && layer.maskSettings}
          <div class="flex items-center gap-1 text-[9px] text-neutral-500 truncate">
            {#if !layer.maskSettings.enabled}
              <span class="text-amber-400/80">{locale.t("common.off")}</span>
            {:else if layer.maskSettings.inpaintArea === "only_masked"}
              <span class="text-sky-400/90">{locale.t("canvas.settings.only_masked_short")} · {layer.maskSettings.cropTargetSize}px</span>
            {:else}
              <span>{locale.t("canvas.settings.whole_short")}</span>
            {/if}
            {#if layer.maskSettings.useCustomDenoise}
              <span>· d={layer.maskSettings.denoise.toFixed(2)}</span>
            {/if}
          </div>
        {:else if layer.type === "region" && layer.regionSettings}
          <div class="text-[9px] text-neutral-500 truncate">
            {#if !layer.regionSettings.enabled}
              <span class="text-amber-400/80">{locale.t("common.off")}</span>
            {:else if layer.regionSettings.prompt.trim()}
              <span>{layer.regionSettings.prompt.trim()}</span>
            {:else}
              <span class="italic">{locale.t("canvas.settings.region_empty_prompt")}</span>
            {/if}
          </div>
        {:else if layer.type === "controlnet" && layer.controlnetSettings}
          <div class="text-[9px] text-neutral-500 truncate">
            {layer.controlnetSettings.controlnetModel || locale.t("canvas.settings.cn_no_model")}
          </div>
        {:else if layer.type === "raster" && layer.rasterSettings && layer.rasterSettings.blendMode !== "source-over"}
          <div class="text-[9px] text-neutral-500 truncate">
            {layer.rasterSettings.blendMode}
          </div>
        {/if}
      {/if}
    </div>

    <!-- Per-row actions -->
    <div class="flex items-center gap-0.5 shrink-0">
      <div class="{isActive ? 'flex' : 'hidden group-hover:flex'} items-center gap-0.5">
        {#if !isBase}
          <button
            onclick={(e) => {
              e.stopPropagation();
              if (canMoveUp) canvas.reorderLayer(layer.id, 'up');
            }}
            disabled={!canMoveUp}
            class="w-5 h-5 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-200 hover:bg-neutral-700 {canMoveUp ? '' : 'opacity-40 cursor-not-allowed'}"
            title={locale.t('canvas.move_up_title')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
          </button>
          <button
            onclick={(e) => {
              e.stopPropagation();
              if (canMoveDown) canvas.reorderLayer(layer.id, 'down');
            }}
            disabled={!canMoveDown}
            class="w-5 h-5 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-200 hover:bg-neutral-700 {canMoveDown ? '' : 'opacity-40 cursor-not-allowed'}"
            title={locale.t('canvas.move_down_title')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          <button
            onclick={(e) => {
              e.stopPropagation();
              canvas.duplicateLayer(layer.id);
            }}
            class="w-5 h-5 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-200 hover:bg-neutral-700"
            title={locale.t('canvas.duplicate')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
          <button
            onclick={(e) => {
              e.stopPropagation();
              if (canDelete) canvas.removeLayer(layer.id);
            }}
            class="w-5 h-5 flex items-center justify-center rounded text-neutral-500 hover:text-red-400 hover:bg-neutral-700 {canDelete ? '' : 'opacity-40 cursor-not-allowed'}"
            title={locale.t('canvas.delete_layer')}
            disabled={!canDelete}
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        {/if}
      </div>

      <!-- Per-layer settings toggle -->
      <button
        onclick={(e) => {
          e.stopPropagation();
          canvas.setActiveLayer(layer.id);
          canvas.toggleLayerSettings(layer.id);
        }}
        class="shrink-0 w-5 h-5 flex items-center justify-center rounded hover:bg-neutral-700 {isSettingsOpen ? 'text-indigo-300 bg-neutral-700/80' : 'text-neutral-500 hover:text-neutral-200'}"
        title={locale.t("canvas.layer_settings")}
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>

      <!-- Lock toggle (Base layer stays locked) -->
      <button
        onclick={(e) => {
          e.stopPropagation();
          if (!isBase) canvas.toggleLayerLock(layer.id);
        }}
        disabled={isBase}
        class="shrink-0 w-5 h-5 flex items-center justify-center rounded {isBase ? 'text-amber-400/80 cursor-default' : 'hover:bg-neutral-700 ' + (layer.locked ? 'text-indigo-400' : 'text-neutral-600')}"
        title={isBase ? locale.t('canvas.layer.base_locked_tip') : layer.locked ? locale.t('canvas.unlock_layer') : locale.t('canvas.lock_layer')}
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          {#if layer.locked}
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
          {:else}
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>
          {/if}
        </svg>
      </button>
    </div>
  </div>

  <!-- Quick Opacity sub-row (active layer) -->
  {#if isActive && !isSettingsOpen}
    <div class="flex items-center gap-2 px-2 py-1 border-t border-neutral-700/60 bg-neutral-900/40">
      <span class="text-[10px] text-neutral-500 shrink-0">{locale.t('canvas.opacity')}</span>
      <input
        type="range"
        value={layer.opacity}
        oninput={(e) => canvas.setLayerOpacity(layer.id, parseFloat((e.target as HTMLInputElement).value))}
        onclick={(e) => e.stopPropagation()}
        min="0"
        max="1"
        step="0.05"
        class="flex-1 accent-indigo-500"
      />
      <span class="text-[10px] text-neutral-400 tabular-nums shrink-0 w-8 text-right">{Math.round(layer.opacity * 100)}%</span>
    </div>
  {/if}

  <!-- Expanded Per-Layer Settings Panel -->
  {#if isSettingsOpen}
    <div
      class="px-2.5 py-2 border-t border-neutral-700/60 bg-neutral-900/60 space-y-2 text-[11px]"
      onclick={(e) => e.stopPropagation()}
    >
      <!-- Common Opacity -->
      <div class="flex items-center gap-2">
        <span class="text-[10px] text-neutral-400 shrink-0">{locale.t('canvas.opacity')}</span>
        <input
          type="range"
          value={layer.opacity}
          oninput={(e) => canvas.setLayerOpacity(layer.id, parseFloat((e.target as HTMLInputElement).value))}
          min="0"
          max="1"
          step="0.05"
          class="flex-1 accent-indigo-500"
        />
        <span class="text-[10px] text-neutral-300 tabular-nums w-8 text-right">{Math.round(layer.opacity * 100)}%</span>
      </div>

      <!-- MASK SETTINGS -->
      {#if layer.type === "mask" && layer.maskSettings}
        {@const ms = layer.maskSettings}
        <div class="flex items-center justify-between gap-2">
          <label class="flex items-center gap-1.5 text-[11px] text-neutral-300">
            <input
              type="checkbox"
              checked={ms.enabled}
              onchange={(e) => canvas.updateMaskSettings(layer.id, { enabled: (e.currentTarget as HTMLInputElement).checked })}
              class="accent-rose-500"
            />
            {locale.t("canvas.settings.enable_for_gen")}
          </label>
          <label class="flex items-center gap-1 text-[10px] text-neutral-400">
            {locale.t("canvas.settings.color")}
            <input
              type="color"
              value={ms.color}
              onchange={(e) => canvas.updateMaskSettings(layer.id, { color: (e.currentTarget as HTMLInputElement).value })}
              class="w-5 h-5 rounded border border-neutral-600 bg-transparent cursor-pointer"
            />
          </label>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.layer_prompt")}</label>
          <textarea
            rows="2"
            value={ms.prompt}
            oninput={(e) => canvas.updateMaskSettings(layer.id, { prompt: (e.currentTarget as HTMLTextAreaElement).value })}
            placeholder={locale.t("canvas.settings.mask_prompt_placeholder")}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-indigo-500"
          ></textarea>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.layer_negative")}</label>
          <input
            type="text"
            value={ms.negativePrompt}
            oninput={(e) => canvas.updateMaskSettings(layer.id, { negativePrompt: (e.currentTarget as HTMLInputElement).value })}
            placeholder={locale.t("canvas.settings.negative_placeholder")}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <!-- Custom Denoise -->
        <div class="space-y-1">
          <label class="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input
              type="checkbox"
              checked={ms.useCustomDenoise}
              onchange={(e) => canvas.updateMaskSettings(layer.id, { useCustomDenoise: (e.currentTarget as HTMLInputElement).checked })}
              class="accent-indigo-500"
            />
            {locale.t("canvas.settings.custom_denoise")}
          </label>
          {#if ms.useCustomDenoise}
            <div class="flex items-center gap-2">
              <input
                type="range"
                value={ms.denoise}
                oninput={(e) => canvas.updateMaskSettings(layer.id, { denoise: parseFloat((e.currentTarget as HTMLInputElement).value) })}
                min="0.01"
                max="1"
                step="0.01"
                class="flex-1 accent-indigo-500"
              />
              <span class="text-[10px] text-neutral-300 tabular-nums w-8 text-right">{ms.denoise.toFixed(2)}</span>
            </div>
          {/if}
        </div>

        <!-- Grow Mask & Blur -->
        <div class="grid grid-cols-2 gap-2">
          <div>
            <div class="flex justify-between text-[10px] text-neutral-400">
              <span>{locale.t("canvas.settings.grow_mask")}</span>
              <span class="tabular-nums">{ms.growMaskBy}px</span>
            </div>
            <input
              type="range"
              value={ms.growMaskBy}
              oninput={(e) => canvas.updateMaskSettings(layer.id, { growMaskBy: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
              min="0"
              max="64"
              step="1"
              class="w-full accent-indigo-500"
            />
          </div>
          <div>
            <div class="flex justify-between text-[10px] text-neutral-400">
              <span>{locale.t("canvas.settings.mask_blur")}</span>
              <span class="tabular-nums">{ms.maskBlur}px</span>
            </div>
            <input
              type="range"
              value={ms.maskBlur}
              oninput={(e) => canvas.updateMaskSettings(layer.id, { maskBlur: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
              min="0"
              max="64"
              step="1"
              class="w-full accent-indigo-500"
            />
          </div>
        </div>

        <!-- Neo-Forge / A1111 Inpaint Area -->
        <div class="space-y-1.5 pt-1 border-t border-neutral-800">
          <div class="text-[10px] text-neutral-400">{locale.t("canvas.settings.inpaint_area")}</div>
          <div class="grid grid-cols-2 gap-1">
            <button
              type="button"
              onclick={() => canvas.updateMaskSettings(layer.id, { inpaintArea: "whole" })}
              class="px-2 py-1 rounded border text-[10px] transition-colors {ms.inpaintArea === 'whole'
                ? 'border-indigo-500 bg-indigo-500/15 text-indigo-200'
                : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
            >
              {locale.t("canvas.settings.whole_picture")}
            </button>
            <button
              type="button"
              onclick={() => canvas.updateMaskSettings(layer.id, { inpaintArea: "only_masked" })}
              class="px-2 py-1 rounded border text-[10px] transition-colors {ms.inpaintArea === 'only_masked'
                ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
            >
              {locale.t("canvas.settings.only_masked")}
            </button>
          </div>

          {#if ms.inpaintArea === "only_masked"}
            <div class="space-y-1.5 rounded bg-neutral-950/60 p-1.5 border border-sky-900/50">
              <div>
                <div class="flex justify-between text-[10px] text-neutral-400">
                  <span>{locale.t("canvas.settings.crop_padding")}</span>
                  <span class="tabular-nums">{ms.onlyMaskedPadding}px</span>
                </div>
                <input
                  type="range"
                  value={ms.onlyMaskedPadding}
                  oninput={(e) => canvas.updateMaskSettings(layer.id, { onlyMaskedPadding: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
                  min="0"
                  max="256"
                  step="4"
                  class="w-full accent-sky-500"
                />
              </div>

              <div>
                <div class="flex justify-between text-[10px] text-neutral-400 mb-1">
                  <span>{locale.t("canvas.settings.crop_target_size")}</span>
                  <span class="tabular-nums text-sky-300">{ms.cropTargetSize}px</span>
                </div>
                <div class="flex gap-1 flex-wrap mb-1">
                  {#each CROP_SIZE_PRESETS as sz}
                    <button
                      type="button"
                      onclick={() => canvas.updateMaskSettings(layer.id, { cropTargetSize: sz })}
                      class="px-1.5 py-0.5 rounded text-[9px] border {ms.cropTargetSize === sz
                        ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                        : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
                    >
                      {sz}
                    </button>
                  {/each}
                </div>
                <input
                  type="range"
                  value={ms.cropTargetSize}
                  oninput={(e) => canvas.updateMaskSettings(layer.id, { cropTargetSize: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
                  min="256"
                  max="2048"
                  step="64"
                  class="w-full accent-sky-500"
                />
              </div>
            </div>
          {/if}

          <label class="flex items-center gap-1.5 text-[10px] text-neutral-400">
            <input
              type="checkbox"
              checked={ms.preserveUnmasked}
              onchange={(e) => canvas.updateMaskSettings(layer.id, { preserveUnmasked: (e.currentTarget as HTMLInputElement).checked })}
              class="accent-indigo-500"
            />
            {locale.t("canvas.settings.preserve_unmasked")}
          </label>
        </div>

        <div class="flex gap-1.5 pt-1">
          <button
            type="button"
            onclick={triggerImportImage}
            class="flex-1 px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-indigo-500"
          >
            {locale.t("canvas.settings.import_mask")}
          </button>
          <button
            type="button"
            onclick={() => {
              canvasHistory.snapshot(layer.id);
              canvas.clearLayer(layer.id);
            }}
            class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-red-500 hover:text-red-300"
          >
            {locale.t("canvas.clear")}
          </button>
        </div>

      <!-- REGION SETTINGS -->
      {:else if layer.type === "region" && layer.regionSettings}
        {@const rs = layer.regionSettings}
        <div class="flex items-center justify-between gap-2">
          <label class="flex items-center gap-1.5 text-[11px] text-neutral-300">
            <input
              type="checkbox"
              checked={rs.enabled}
              onchange={(e) => canvas.updateRegionSettings(layer.id, { enabled: (e.currentTarget as HTMLInputElement).checked })}
              class="accent-amber-500"
            />
            {locale.t("canvas.settings.enable_for_gen")}
          </label>
          <label class="flex items-center gap-1 text-[10px] text-neutral-400">
            {locale.t("canvas.settings.color")}
            <input
              type="color"
              value={rs.color}
              onchange={(e) => canvas.updateRegionSettings(layer.id, { color: (e.currentTarget as HTMLInputElement).value })}
              class="w-5 h-5 rounded border border-neutral-600 bg-transparent cursor-pointer"
            />
          </label>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.region_prompt")}</label>
          <textarea
            rows="2"
            value={rs.prompt}
            oninput={(e) => canvas.updateRegionSettings(layer.id, { prompt: (e.currentTarget as HTMLTextAreaElement).value })}
            placeholder={locale.t("canvas.settings.region_prompt_placeholder")}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-amber-500"
          ></textarea>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.layer_negative")}</label>
          <input
            type="text"
            value={rs.negativePrompt}
            oninput={(e) => canvas.updateRegionSettings(layer.id, { negativePrompt: (e.currentTarget as HTMLInputElement).value })}
            placeholder={locale.t("canvas.settings.negative_placeholder")}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-amber-500"
          />
        </div>

        <div>
          <div class="flex justify-between text-[10px] text-neutral-400">
            <span>{locale.t("canvas.settings.region_strength")}</span>
            <span class="tabular-nums">{rs.strength.toFixed(2)}</span>
          </div>
          <input
            type="range"
            value={rs.strength}
            oninput={(e) => canvas.updateRegionSettings(layer.id, { strength: parseFloat((e.currentTarget as HTMLInputElement).value) })}
            min="0.1"
            max="2"
            step="0.05"
            class="w-full accent-amber-500"
          />
        </div>

        <div class="space-y-1">
          <label class="flex items-center gap-1.5 text-[10px] text-neutral-300">
            <input
              type="checkbox"
              checked={rs.useCustomDenoise}
              onchange={(e) => canvas.updateRegionSettings(layer.id, { useCustomDenoise: (e.currentTarget as HTMLInputElement).checked })}
              class="accent-amber-500"
            />
            {locale.t("canvas.settings.custom_denoise")}
          </label>
          {#if rs.useCustomDenoise}
            <div class="flex items-center gap-2">
              <input
                type="range"
                value={rs.denoise}
                oninput={(e) => canvas.updateRegionSettings(layer.id, { denoise: parseFloat((e.currentTarget as HTMLInputElement).value) })}
                min="0.01"
                max="1"
                step="0.01"
                class="flex-1 accent-amber-500"
              />
              <span class="text-[10px] text-neutral-300 tabular-nums w-8 text-right">{rs.denoise.toFixed(2)}</span>
            </div>
          {/if}
        </div>

        <div>
          <div class="flex justify-between text-[10px] text-neutral-400">
            <span>{locale.t("canvas.settings.mask_blur")}</span>
            <span class="tabular-nums">{rs.maskBlur}px</span>
          </div>
          <input
            type="range"
            value={rs.maskBlur}
            oninput={(e) => canvas.updateRegionSettings(layer.id, { maskBlur: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
            min="0"
            max="64"
            step="1"
            class="w-full accent-amber-500"
          />
        </div>

        <div class="space-y-1.5 pt-1 border-t border-neutral-800">
          <div class="text-[10px] text-neutral-400">{locale.t("canvas.settings.inpaint_area")}</div>
          <div class="grid grid-cols-2 gap-1">
            <button
              type="button"
              onclick={() => canvas.updateRegionSettings(layer.id, { inpaintArea: "whole" })}
              class="px-2 py-1 rounded border text-[10px] transition-colors {rs.inpaintArea === 'whole'
                ? 'border-indigo-500 bg-indigo-500/15 text-indigo-200'
                : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
            >
              {locale.t("canvas.settings.whole_picture")}
            </button>
            <button
              type="button"
              onclick={() => canvas.updateRegionSettings(layer.id, { inpaintArea: "only_masked" })}
              class="px-2 py-1 rounded border text-[10px] transition-colors {rs.inpaintArea === 'only_masked'
                ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
            >
              {locale.t("canvas.settings.only_masked")}
            </button>
          </div>

          {#if rs.inpaintArea === "only_masked"}
            <div class="space-y-1.5 rounded bg-neutral-950/60 p-1.5 border border-sky-900/50">
              <div>
                <div class="flex justify-between text-[10px] text-neutral-400">
                  <span>{locale.t("canvas.settings.crop_padding")}</span>
                  <span class="tabular-nums">{rs.onlyMaskedPadding}px</span>
                </div>
                <input
                  type="range"
                  value={rs.onlyMaskedPadding}
                  oninput={(e) => canvas.updateRegionSettings(layer.id, { onlyMaskedPadding: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
                  min="0"
                  max="256"
                  step="4"
                  class="w-full accent-sky-500"
                />
              </div>

              <div>
                <div class="flex justify-between text-[10px] text-neutral-400 mb-1">
                  <span>{locale.t("canvas.settings.crop_target_size")}</span>
                  <span class="tabular-nums text-sky-300">{rs.cropTargetSize}px</span>
                </div>
                <div class="flex gap-1 flex-wrap mb-1">
                  {#each CROP_SIZE_PRESETS as sz}
                    <button
                      type="button"
                      onclick={() => canvas.updateRegionSettings(layer.id, { cropTargetSize: sz })}
                      class="px-1.5 py-0.5 rounded text-[9px] border {rs.cropTargetSize === sz
                        ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                        : 'border-neutral-700 text-neutral-400 hover:border-neutral-500'}"
                    >
                      {sz}
                    </button>
                  {/each}
                </div>
                <input
                  type="range"
                  value={rs.cropTargetSize}
                  oninput={(e) => canvas.updateRegionSettings(layer.id, { cropTargetSize: parseInt((e.currentTarget as HTMLInputElement).value, 10) })}
                  min="256"
                  max="2048"
                  step="64"
                  class="w-full accent-sky-500"
                />
              </div>
            </div>
          {/if}
        </div>

        <div class="flex gap-1.5 pt-1">
          <button
            type="button"
            onclick={() => {
              canvasHistory.snapshot(layer.id);
              canvas.clearLayer(layer.id);
            }}
            class="flex-1 px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-red-500 hover:text-red-300"
          >
            {locale.t("canvas.clear")}
          </button>
        </div>

      <!-- CONTROLNET SETTINGS -->
      {:else if layer.type === "controlnet" && layer.controlnetSettings}
        {@const cn = layer.controlnetSettings}
        <label class="flex items-center gap-1.5 text-[11px] text-neutral-300">
          <input
            type="checkbox"
            checked={cn.enabled}
            onchange={(e) => canvas.updateControlNetSettings(layer.id, { enabled: (e.currentTarget as HTMLInputElement).checked })}
            class="accent-cyan-500"
          />
          {locale.t("canvas.settings.enable_for_gen")}
        </label>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.cn_preset")}</label>
          <select
            value={cn.preset ?? ""}
            onchange={(e) => applyControlNetPreset((e.currentTarget as HTMLSelectElement).value)}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 focus:outline-none focus:border-cyan-500"
          >
            <option value="">{locale.t("canvas.settings.cn_custom")}</option>
            {#each CONTROLNET_PRESETS as preset (preset.id)}
              <option value={preset.id}>{preset.label}</option>
            {/each}
          </select>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.cn_model")}</label>
          <select
            value={cn.controlnetModel ?? ""}
            onchange={(e) => canvas.updateControlNetSettings(layer.id, { controlnetModel: (e.currentTarget as HTMLSelectElement).value || null })}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 focus:outline-none focus:border-cyan-500"
          >
            <option value="">{locale.t("canvas.settings.cn_no_model")}</option>
            {#each controlnetModels as modelName (modelName)}
              <option value={modelName}>{modelName}</option>
            {/each}
          </select>
        </div>

        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.cn_preprocessor")}</label>
          <select
            value={cn.preprocessor ?? ""}
            onchange={(e) => canvas.updateControlNetSettings(layer.id, { preprocessor: (e.currentTarget as HTMLSelectElement).value || null })}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 focus:outline-none focus:border-cyan-500"
          >
            <option value="">{locale.t("common.none")}</option>
            {#each CONTROLNET_PREPROCESSOR_OPTIONS as prep (prep)}
              <option value={prep}>{prep}</option>
            {/each}
          </select>
        </div>

        <div>
          <div class="flex justify-between text-[10px] text-neutral-400">
            <span>{locale.t("canvas.settings.cn_strength")}</span>
            <span class="tabular-nums">{cn.strength.toFixed(2)}</span>
          </div>
          <input
            type="range"
            value={cn.strength}
            oninput={(e) => canvas.updateControlNetSettings(layer.id, { strength: parseFloat((e.currentTarget as HTMLInputElement).value) })}
            min="0"
            max={generation.isAnima ? 4 : 2}
            step="0.05"
            class="w-full accent-cyan-500"
          />
        </div>

        <div class="grid grid-cols-2 gap-2">
          <div>
            <div class="flex justify-between text-[10px] text-neutral-400">
              <span>{locale.t("canvas.settings.cn_start")}</span>
              <span class="tabular-nums">{Math.round(cn.startPercent * 100)}%</span>
            </div>
            <input
              type="range"
              value={cn.startPercent}
              oninput={(e) => canvas.updateControlNetSettings(layer.id, { startPercent: parseFloat((e.currentTarget as HTMLInputElement).value) })}
              min="0"
              max="1"
              step="0.05"
              class="w-full accent-cyan-500"
            />
          </div>
          <div>
            <div class="flex justify-between text-[10px] text-neutral-400">
              <span>{locale.t("canvas.settings.cn_end")}</span>
              <span class="tabular-nums">{Math.round(cn.endPercent * 100)}%</span>
            </div>
            <input
              type="range"
              value={cn.endPercent}
              oninput={(e) => canvas.updateControlNetSettings(layer.id, { endPercent: parseFloat((e.currentTarget as HTMLInputElement).value) })}
              min="0"
              max="1"
              step="0.05"
              class="w-full accent-cyan-500"
            />
          </div>
        </div>

        <div class="flex gap-1.5 pt-1">
          <button
            type="button"
            onclick={triggerImportImage}
            class="flex-1 px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-cyan-500"
          >
            {locale.t("canvas.settings.import_image")}
          </button>
          <button
            type="button"
            onclick={() => {
              canvasHistory.snapshot(layer.id);
              canvas.clearLayer(layer.id);
            }}
            class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-red-500 hover:text-red-300"
          >
            {locale.t("canvas.clear")}
          </button>
        </div>

      <!-- RASTER SETTINGS -->
      {:else if layer.type === "raster" && layer.rasterSettings}
        {@const rs = layer.rasterSettings}
        <div>
          <label class="block text-[10px] text-neutral-400 mb-0.5">{locale.t("canvas.settings.blend_mode")}</label>
          <select
            value={rs.blendMode}
            onchange={(e) => canvas.updateRasterSettings(layer.id, { blendMode: (e.currentTarget as HTMLSelectElement).value as RasterBlendMode })}
            class="w-full rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-[11px] text-neutral-100 focus:outline-none focus:border-indigo-500"
          >
            {#each BLEND_OPTIONS as opt (opt.value)}
              <option value={opt.value}>{opt.label}</option>
            {/each}
          </select>
        </div>

        {#if !isBase}
          <div class="flex flex-wrap gap-1.5 pt-1">
            <button
              type="button"
              onclick={triggerImportImage}
              class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-indigo-500"
            >
              {locale.t("canvas.settings.import_image")}
            </button>
            <button
              type="button"
              onclick={() => {
                canvas.setActiveLayer(layer.id);
                canvas.sendActiveLayerToMask();
              }}
              class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-rose-500"
            >
              {locale.t("canvas.settings.to_mask")}
            </button>
            {#if canMergeDown}
              <button
                type="button"
                onclick={() => canvas.mergeLayerDown(layer.id)}
                class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-indigo-500"
              >
                {locale.t("canvas.settings.merge_down")}
              </button>
            {/if}
            <button
              type="button"
              onclick={() => {
                canvasHistory.snapshot(layer.id);
                canvas.clearLayer(layer.id);
              }}
              class="px-2 py-1 rounded border border-neutral-700 text-[10px] text-neutral-300 hover:border-red-500 hover:text-red-300"
            >
              {locale.t("canvas.clear")}
            </button>
          </div>
        {:else}
          <div class="space-y-1.5 pt-0.5">
            <p class="text-[10px] text-neutral-500">{locale.t("canvas.layer.base_locked_tip")}</p>
            <div class="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={baseBusy}
                onclick={triggerImportImage}
                class="flex-1 px-2 py-1 rounded-md border border-neutral-700 bg-neutral-800/60 text-[10px] text-neutral-200 hover:border-indigo-500 hover:text-indigo-200 transition-colors disabled:opacity-50"
              >
                {locale.t("canvas.base.replace")}
              </button>
              <button
                type="button"
                disabled={baseBusy}
                onclick={handleBasePaste}
                class="px-2 py-1 rounded-md border border-neutral-700 bg-neutral-800/60 text-[10px] text-neutral-200 hover:border-emerald-500 hover:text-emerald-200 transition-colors disabled:opacity-50"
              >
                {locale.t("canvas.base.paste")}
              </button>
              {#if rs.imageUrl || canvas.baseImageUrl}
                <button
                  type="button"
                  disabled={baseBusy}
                  onclick={handleBaseClear}
                  class="px-2 py-1 rounded-md border border-neutral-700 bg-neutral-800/60 text-[10px] text-neutral-300 hover:border-red-500 hover:text-red-300 transition-colors disabled:opacity-50"
                >
                  {locale.t("canvas.base.clear")}
                </button>
              {/if}
            </div>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>
