<script lang="ts">
  import { generation } from "../../stores/generation.svelte.js";
  import { gallery } from "../../stores/gallery.svelte.js";
  import { canvas } from "../../stores/canvas.svelte.js";
  import { models } from "../../stores/models.svelte.js";
  import { locale } from "../../stores/locale.svelte.js";
  import { uploadImageBytes, readClipboardImageSafe, downloadModel } from "../../utils/api.js";
  import { getClipboardImageFile } from "../../utils/metadataImport.js";
  import { ipcListen } from "../../utils/ipc.js";
  import { onMount } from "svelte";
  import InfoTip from "../ui/InfoTip.svelte";
  import EditableValue from "../ui/EditableValue.svelte";
  import CameraAnglePicker from "./CameraAnglePicker.svelte";
  import { architectures } from "../../stores/architectures.svelte.js";
  import { findFamily, registeredMode, registeredSampling } from "../../utils/architectures.js";
  import {
    KREA2_EDIT_LORAS,
    KREA2_EDIT_METHODS,
    fitKrea2EditSize,
    installedKrea2EditLora,
    type Krea2EditMethod,
  } from "../../utils/krea2Edit.js";

  let uploadingSlot = $state<number | null>(null);
  let dropSlot = $state<number | null>(null);
  let pasteSlot = $state<number | null>(null);
  let dropZone = $state<HTMLElement | null>(null);
  let fileInputs = $state<(HTMLInputElement | null)[]>([]);

  const slotCount = $derived(generation.editReferenceSlotCount);
  // Up to three slots are always shown. Beyond that (FLUX 3 Klein's ten), show
  // the filled ones plus one empty slot, so the panel grows as images are added.
  const visibleSlotCount = $derived.by(() => {
    if (slotCount <= 3) return slotCount;
    let lastFilled = -1;
    for (let i = 0; i < slotCount; i++) {
      if (generation.editReferenceImages[i] || generation.editReferencePreviews[i]) lastFilled = i;
    }
    return Math.min(slotCount, Math.max(3, lastFilled + 2));
  });
  // A registered architecture's edit mode (src-tauri/src/architectures).
  const registeredEdit = $derived.by(() => {
    void architectures.version;
    const found = findFamily(generation.modelFamily);
    const mode = registeredMode(generation.modelFamily, "image_edit");
    return found && mode ? { label: found.family.label, arch: found.arch, mode } : null;
  });
  const familyBadge = $derived(
    generation.isComfyPartner
      ? generation.comfyPartnerModel?.label ?? null
      : registeredEdit
      ? registeredEdit.label
      : generation.isFlux3
      ? locale.t("generation.image_edit.family_badge.flux3klein")
      : generation.isQwenEditPlus
      ? locale.t("generation.image_edit.family_badge.qwen_edit_plus")
      : generation.isFluxKontext
        ? locale.t("generation.image_edit.family_badge.flux1kontext")
        : generation.isQwenEdit
          ? locale.t("generation.image_edit.family_badge.qwen_edit")
          : generation.isAnima
            ? locale.t("generation.image_edit.family_badge.anima")
            : generation.isKrea2
              ? locale.t("generation.image_edit.family_badge.krea2")
              : null,
  );

  // Anima ReStyler needs the Anima Edit LoRA; the workflow loads it by this exact
  // filename (ANIMA_EDIT_LORA_FILENAME in src-tauri/src/comfyui/nodes.rs).
  const animaEditLora = {
    url: "https://civitai.com/api/download/models/3089149",
    category: "loras",
    filename: "AnimeEditV2.safetensors",
  };
  // endsWith so a file nested in a subfolder still counts as installed.
  const animaLoraInstalled = $derived(
    models.loras.some((m) => m.endsWith(animaEditLora.filename)),
  );

  // Files the registered edit mode loads by fixed name (an edit LoRA) that
  // are not installed yet. endsWith so a file in a subfolder counts.
  const missingRequiredFiles = $derived(
    (registeredEdit?.mode.required_files ?? []).filter((file) => {
      const installed = file.category === "loras" ? models.loras : (models.serverModels[file.category] ?? []);
      return !installed.some((m) => m.split(/[\\/]/).pop()?.toLowerCase() === file.filename.toLowerCase());
    }),
  );
    async function downloadRequiredFile(file: { url: string; category: string; filename: string }) {
    loraDownloadError = null;
    loraDownloading = true;
    downloadingFilename = file.filename;
    try {
      await downloadModel(file.url, file.category, file.filename);
      await models.refresh();
    } catch (e) {
      loraDownloadError = locale.t("generation.image_edit.camera.download_failed", { error: String(e) });
    } finally {
      loraDownloading = false;
    }
  }

  // Krea 2 edits through the selected method's edit LoRA (utils/krea2Edit.ts).
  const krea2Lora = $derived(KREA2_EDIT_LORAS[generation.krea2EditMethod]);
  const krea2LoraInstalled = $derived(
    installedKrea2EditLora(models.loras, generation.krea2EditMethod) !== null,
  );
  /** Identity and General Edit run on the comfyui-krea2edit nodes and take the fidelity dials. */
  const krea2UsesPatch = $derived(generation.krea2EditMethod !== "style");
  let downloadingFilename = $state("");

  let loraDownloading = $state(false);
  let loraDownloadError = $state<string | null>(null);
  let dlBytes = $state(0);
  let dlTotal = $state(0);
  const dlPercent = $derived(dlTotal > 0 ? Math.round((dlBytes / dlTotal) * 100) : 0);

  async function downloadAnimaLora() {
    loraDownloadError = null;
    loraDownloading = true;
    downloadingFilename = animaEditLora.filename;
    try {
      await downloadModel(animaEditLora.url, animaEditLora.category, animaEditLora.filename);
      await models.refresh();
    } catch (e) {
      loraDownloadError = `Download failed: ${e}`;
    } finally {
      loraDownloading = false;
    }
  }

  async function downloadKrea2Lora() {
    const lora = krea2Lora;
    loraDownloadError = null;
    loraDownloading = true;
    downloadingFilename = lora.filename;
    try {
      await downloadModel(lora.url, "loras", lora.filename, undefined, lora.sha256);
      await models.refresh();
    } catch (e) {
      loraDownloadError = `Download failed: ${e}`;
    } finally {
      loraDownloading = false;
    }
  }

  onMount(() => {
    let unlisten: (() => void) | null = null;
    void ipcListen("download:progress", (event: any) => {
      const data = event.payload as { downloaded: number; total: number; done: boolean };
      if (data.done) {
        dlBytes = 0;
        dlTotal = 0;
      } else {
        dlBytes = data.downloaded;
        dlTotal = data.total;
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  });

  $effect(() => {
    const el = dropZone;
    if (!el) return;
    const onPaste = async (event: ClipboardEvent) => {
      if (pasteSlot === null) return;
      const target = event.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      await handlePaste(pasteSlot, getClipboardImageFile(event));
    };
    window.addEventListener("paste", onPaste, { capture: true });
    return () => window.removeEventListener("paste", onPaste, { capture: true });
  });

  function bindTauriSlotDrop(node: HTMLElement, slot: number) {
    let currentSlot = slot;
    const handler = async (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; filename?: string }>).detail;
      const path = detail?.path;
      if (!path) return;
      try {
        const { readFile } = await import("@tauri-apps/plugin-fs");
        const bytes = await readFile(path);
        const filename = detail.filename || `reference_${currentSlot + 1}.png`;
        const ext = filename.split(".").pop()?.toLowerCase();
        const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
        const file = new File([bytes], filename, { type: mime });
        await uploadToSlot(currentSlot, file);
      } catch (err) {
        console.error("Failed to handle Tauri drop for Image Edit slot:", err);
      }
    };
    node.addEventListener("tauri-file-drop", handler);
    return {
      update(nextSlot: number) {
        currentSlot = nextSlot;
      },
      destroy() {
        node.removeEventListener("tauri-file-drop", handler);
      },
    };
  }

  /** Decode, optionally downscale to a sane max dimension, and report final size. */
  async function prepareImage(
    file: File,
    maxDimension = 1536,
  ): Promise<{ file: File; width: number; height: number }> {
    if (!file.type.startsWith("image/")) return { file, width: 0, height: 0 };

    const sourceUrl = URL.createObjectURL(file);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Failed to decode reference image"));
        img.src = sourceUrl;
      });

      const { width, height } = image;
      const longestSide = Math.max(width, height);
      if (!longestSide || longestSide <= maxDimension) {
        return { file, width, height };
      }

      const scale = maxDimension / longestSide;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));

      const canvasEl = document.createElement("canvas");
      canvasEl.width = targetWidth;
      canvasEl.height = targetHeight;
      const ctx = canvasEl.getContext("2d");
      if (!ctx) return { file, width, height };
      ctx.drawImage(image, 0, 0, targetWidth, targetHeight);

      const outputType = file.type === "image/png" ? "image/png" : "image/jpeg";
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasEl.toBlob(resolve, outputType, outputType === "image/jpeg" ? 0.92 : undefined),
      );
      if (!blob) return { file, width, height };

      return {
        file: new File([blob], file.name, { type: outputType }),
        width: targetWidth,
        height: targetHeight,
      };
    } catch {
      return { file, width: 0, height: 0 };
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  }

  /** Snap to a multiple of 16, which Qwen's SD3-style latent expects cleanly. */
  function snap16(value: number): number {
    return Math.max(16, Math.round(value / 16) * 16);
  }

  /**
   * A registered edit model samples at the reference's aspect, no larger than
   * the mode's own base size in pixels (MOSS-Image: 1 MP, as Comfy-Org's edit
   * template scales it), rounded to the model's size multiple.
   */
  function fitRegisteredEditSize(width: number, height: number): { width: number; height: number } | null {
    if (!registeredEdit) return null;
    const sampling = registeredSampling(generation.modelFamily, "image_edit");
    const step = Math.max(8, registeredEdit.arch.resolution_multiple || 16);
    const maxPixels = sampling ? sampling.width * sampling.height : width * height;
    const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
    const snap = (v: number) => Math.max(step, Math.round((v * scale) / step) * step);
    return { width: snap(width), height: snap(height) };
  }

  async function uploadToSlot(slot: number, file: File) {
    if (!file.type.startsWith("image/")) return;
    const prepared = await prepareImage(file);
    const previewUrl = URL.createObjectURL(prepared.file);
    generation.setEditReference(slot, generation.editReferenceImages[slot] ?? null, previewUrl);
    uploadingSlot = slot;
    try {
      const buffer = await prepared.file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buffer));
      const result = await uploadImageBytes(bytes, prepared.file.name, generation.isNovelAi || generation.isComfyPartner);
      generation.setEditReference(slot, result.name, previewUrl);
      // Slot 0 owns the output geometry for Qwen (Kontext re-scales internally),
      // unless Lock resolution is on, which keeps the user's own size. Krea 2
      // edits stay at or under 2 MP, its trained range.
      if (slot === 0 && !generation.resolutionLocked && prepared.width > 0 && prepared.height > 0) {
        const size = registeredEdit
          ? (fitRegisteredEditSize(prepared.width, prepared.height) ?? {
              width: snap16(prepared.width),
              height: snap16(prepared.height),
            })
          : generation.isKrea2
            ? fitKrea2EditSize(prepared.width, prepared.height)
            : { width: snap16(prepared.width), height: snap16(prepared.height) };
        generation.width = size.width;
        generation.height = size.height;
      }
      generation.saveSettings();
    } catch (e) {
      console.error("Failed to upload reference image:", e);
      generation.clearEditReference(slot);
      gallery.showToast(
        `Failed to upload reference image: ${e instanceof Error ? e.message : String(e)}`,
        "error",
      );
    } finally {
      uploadingSlot = null;
    }
  }

  async function handlePaste(slot: number, clipboardFile?: File | null) {
    if (clipboardFile && clipboardFile.type.startsWith("image/")) {
      await uploadToSlot(slot, clipboardFile);
      return;
    }
    const bytes = await readClipboardImageSafe();
    if (!bytes) {
      gallery.showToast("No image found in clipboard", "error");
      return;
    }
    const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
    const file = new File([blob], `reference_${slot + 1}.png`, { type: "image/png" });
    await uploadToSlot(slot, file);
  }

  function clearSlot(slot: number) {
    generation.clearEditReference(slot);
    generation.saveSettings();
  }

  function openFilePicker(slot: number) {
    fileInputs[slot]?.click();
  }

  function swapSlots(a: number, b: number) {
    if (a < 0 || b < 0 || a >= slotCount || b >= slotCount || a === b) return;
    // Reassign arrays directly so setEditReference does not revoke swapped blob URLs.
    const nextImages = [...generation.editReferenceImages];
    const nextPreviews = [...generation.editReferencePreviews];
    [nextImages[a], nextImages[b]] = [nextImages[b], nextImages[a]];
    [nextPreviews[a], nextPreviews[b]] = [nextPreviews[b], nextPreviews[a]];
    generation.editReferenceImages = nextImages;
    generation.editReferencePreviews = nextPreviews;
    generation.saveSettings();
  }

  // How Image Edit works, plus the selected family's own rules, behind one tip.
  const referenceTip = $derived(
    [
      locale.t("generation.image_edit.hint"),
      generation.isFlux3 ? locale.t("generation.image_edit.flux3_note") : null,
      registeredEdit && registeredEdit.mode.max_references > 1
        ? locale.t("generation.image_edit.registered_note", {
            model: registeredEdit.label,
            n: registeredEdit.mode.max_references,
          })
        : null,
      generation.isAnima ? locale.t("generation.image_edit.anima_note") : null,
      generation.isKrea2 && krea2UsesPatch
        ? locale.t("generation.image_edit.krea2_refs_note")
        : null,
      generation.isKrea2 && !krea2UsesPatch
        ? locale.t("generation.image_edit.krea2_style_note")
        : null,
    ]
      .filter(Boolean)
      .join(" "),
  );
</script>

<div class="space-y-3" bind:this={dropZone}>
  <div class="flex items-center justify-between gap-2">
    <label class="text-xs text-neutral-400">
      {locale.t("generation.image_edit.title")}
      <InfoTip text={locale.t("generation.image_edit.hint")} />
    </label>
    {#if familyBadge}
      <span
        class="shrink-0 rounded-full border border-indigo-700/60 bg-indigo-900/30 px-2 py-0.5 text-[10px] text-indigo-300"
      >
        {familyBadge}
      </span>
    {/if}
  </div>

  {#if !generation.supportsImageEditMode}
    <div
      class="rounded-lg border border-amber-700/50 bg-amber-900/20 px-3 py-2 text-xs text-amber-200"
    >
      {locale.t("generation.image_edit.wrong_model")}
    </div>
  {:else}
    {#each missingRequiredFiles as file (file.filename)}
      <button
        class="w-full rounded-lg bg-neutral-800 border border-neutral-700 px-3 py-2 text-xs text-neutral-100 hover:border-indigo-500 transition-colors disabled:opacity-50"
        disabled={loraDownloading}
        onclick={() => downloadRequiredFile(file)}
      >
        {locale.t("generation.image_edit.required_download", { file: file.filename })}{#if file.size}
          <span class="text-neutral-400"> ({file.size})</span>{/if}
      </button>
    {/each}
    {#if registeredEdit && loraDownloading}
      <div class="bg-neutral-800/80 rounded-lg px-3 py-2">
        <div class="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
          <span class="truncate mr-2">
            {locale.t("generation.upscale.downloading", { model: downloadingFilename })}
          </span>
          {#if dlTotal > 0}
            <span class="shrink-0 tabular-nums">
              {locale.formatBytes(dlBytes)} / {locale.formatBytes(dlTotal)} ({dlPercent}%)
            </span>
          {/if}
        </div>
        {#if dlTotal > 0}
          <div class="w-full bg-neutral-700 rounded-full h-1.5 overflow-hidden">
            <div
              class="bg-indigo-400 h-full rounded-full transition-[width] duration-300 ease-out"
              style="width: {dlPercent}%"
            ></div>
          </div>
        {/if}
      </div>
    {/if}
    {#if registeredEdit && loraDownloadError}
      <p class="text-[11px] text-red-400">{loraDownloadError}</p>
    {/if}
    {#if generation.isAnima}
      {#if !animaLoraInstalled}
        <button
          class="w-full rounded-lg bg-neutral-800 border border-neutral-700 px-3 py-2 text-xs text-neutral-100 hover:border-indigo-500 transition-colors disabled:opacity-50"
          disabled={loraDownloading}
          onclick={downloadAnimaLora}
        >
          {locale.t("generation.image_edit.anima_lora_download")}
        </button>
      {/if}
      {#if loraDownloading}
        <div class="bg-neutral-800/80 rounded-lg px-3 py-2">
          <div class="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
            <span class="truncate mr-2">
              {locale.t("generation.upscale.downloading", { model: animaEditLora.filename })}
            </span>
            {#if dlTotal > 0}
              <span class="shrink-0 tabular-nums">
                {locale.formatBytes(dlBytes)} / {locale.formatBytes(dlTotal)} ({dlPercent}%)
              </span>
            {/if}
          </div>
          {#if dlTotal > 0}
            <div class="w-full bg-neutral-700 rounded-full h-1.5 overflow-hidden">
              <div
                class="bg-indigo-400 h-full rounded-full transition-[width] duration-300 ease-out"
                style="width: {dlPercent}%"
              ></div>
            </div>
          {/if}
        </div>
      {/if}
      {#if loraDownloadError}
        <p class="text-[11px] text-red-400">{loraDownloadError}</p>
      {/if}

      <div>
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>
            {locale.t("generation.image_edit.reference_strength")}
            <InfoTip text={locale.t("generation.image_edit.reference_strength_tip")} />
          </span>
          <EditableValue
            value={generation.editReferenceStrength}
            min={0}
            max={1}
            step={0.05}
            decimals={2}
            onchange={(v) => {
              generation.editReferenceStrength = v;
              generation.saveSettings();
            }}
          />
        </label>
        <input
          type="range"
          bind:value={generation.editReferenceStrength}
          onchange={() => generation.saveSettings()}
          min="0"
          max="1"
          step="0.05"
          class="w-full accent-indigo-500"
        />
      </div>

      <label class="flex items-center justify-between gap-3 text-xs text-neutral-300">
        <span class="leading-tight">
          {locale.t("generation.image_edit.split_screen")}
          <InfoTip text={locale.t("generation.image_edit.split_screen_tip")} />
        </span>
        <input
          type="checkbox"
          bind:checked={generation.editSplitScreen}
          onchange={() => generation.saveSettings()}
          class="accent-indigo-500 w-4 h-4 shrink-0"
        />
      </label>
    {/if}

    {#if generation.isKrea2}
      <label class="block text-xs text-neutral-400">
        <span class="flex items-center mb-1">
          {locale.t("generation.image_edit.krea2_method")}
          <InfoTip text={locale.t(`generation.image_edit.krea2_method_tip.${generation.krea2EditMethod}`)} />
        </span>
        <select
          class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-neutral-100 transition-colors focus:border-indigo-500 focus:outline-none"
          aria-label={locale.t("generation.image_edit.krea2_method")}
          value={generation.krea2EditMethod}
          onchange={(e) =>
            generation.setKrea2EditMethod(
              (e.currentTarget as HTMLSelectElement).value as Krea2EditMethod,
            )}
        >
          {#each KREA2_EDIT_METHODS as method (method)}
            <option value={method}>{locale.t(`generation.image_edit.krea2_method_${method}`)}</option>
          {/each}
        </select>
      </label>

      {#if !krea2LoraInstalled}
        <button
          class="w-full rounded-lg bg-neutral-800 border border-neutral-700 px-3 py-2 text-xs text-neutral-100 hover:border-indigo-500 transition-colors disabled:opacity-50"
          disabled={loraDownloading}
          onclick={downloadKrea2Lora}
        >
          {locale.t("generation.image_edit.krea2_lora_download", {
            size: locale.formatBytes(krea2Lora.bytes),
          })}
        </button>
      {/if}

      {#if krea2UsesPatch}
        <div>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>
              {locale.t("generation.image_edit.krea2_ref_boost")}
              <InfoTip text={locale.t("generation.image_edit.krea2_ref_boost_tip")} />
            </span>
            <EditableValue
              value={generation.krea2EditRefBoostEffective}
              min={0.5}
              max={8}
              step={0.25}
              decimals={2}
              onchange={(v) => {
                generation.krea2EditRefBoost = v;
                generation.saveSettings();
              }}
            />
          </label>
          <input
            type="range"
            value={generation.krea2EditRefBoostEffective}
            oninput={(e) =>
              (generation.krea2EditRefBoost = Number((e.currentTarget as HTMLInputElement).value))}
            onchange={() => generation.saveSettings()}
            min="0.5"
            max="8"
            step="0.25"
            class="w-full accent-indigo-500"
          />
        </div>

        <label class="flex items-center justify-between gap-3 text-xs text-neutral-300">
          <span class="leading-tight">
            {locale.t("generation.image_edit.krea2_beside")}
            <InfoTip text={locale.t("generation.image_edit.krea2_beside_tip")} />
          </span>
          <input
            type="checkbox"
            bind:checked={generation.krea2EditBeside}
            onchange={() => generation.saveSettings()}
            class="accent-indigo-500 w-4 h-4 shrink-0"
          />
        </label>
      {/if}
    {/if}

    {#if loraDownloading && generation.isKrea2}
      <div class="bg-neutral-800/80 rounded-lg px-3 py-2">
        <div class="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
          <span class="truncate mr-2">
            {locale.t("generation.upscale.downloading", { model: downloadingFilename })}
          </span>
          {#if dlTotal > 0}
            <span class="shrink-0 tabular-nums">
              {locale.formatBytes(dlBytes)} / {locale.formatBytes(dlTotal)} ({dlPercent}%)
            </span>
          {/if}
        </div>
        {#if dlTotal > 0}
          <div class="w-full bg-neutral-700 rounded-full h-1.5 overflow-hidden">
            <div
              class="bg-indigo-400 h-full rounded-full transition-[width] duration-300 ease-out"
              style="width: {dlPercent}%"
            ></div>
          </div>
        {/if}
      </div>
    {/if}
    {#if loraDownloadError && generation.isKrea2}
      <p class="text-[11px] text-red-400">{loraDownloadError}</p>
    {/if}

    {#if generation.modelFamily === "ideogram46"}
      <label class="flex items-center justify-between gap-3 text-xs text-neutral-300">
        <span class="leading-tight">
          {locale.t("generation.image_edit.ideogram_snapback")}
          <InfoTip text={locale.t("generation.image_edit.ideogram_snapback_tip")} />
        </span>
        <input
          type="checkbox"
          bind:checked={generation.ideogramSnapback}
          onchange={() => generation.saveSettings()}
          class="accent-indigo-500 w-4 h-4 shrink-0"
        />
      </label>
    {/if}

    {#each Array(visibleSlotCount) as _, slot (slot)}
      {@const filename = generation.editReferenceImages[slot]}
      {@const preview = generation.editReferencePreviews[slot]}
      {@const isEmpty = !preview && !filename}
      <div>
        {#if slotCount > 1}
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <span class="text-xs text-neutral-400">
              {locale.t("generation.image_edit.reference_image_n", { n: slot + 1 })}{#if slot === 0}<InfoTip text={referenceTip} />{/if}
            </span>
            {#if !isEmpty}
              <div class="flex items-center gap-0.5">
                <button
                  type="button"
                  class="px-1 py-0.5 rounded text-[11px] leading-none text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 disabled:opacity-30 disabled:cursor-default transition-colors"
                  title="Move up"
                  aria-label="Move reference image {slot + 1} up"
                  disabled={slot === 0}
                  onclick={() => swapSlots(slot, slot - 1)}
                >↑</button>
                <button
                  type="button"
                  class="px-1 py-0.5 rounded text-[11px] leading-none text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 disabled:opacity-30 disabled:cursor-default transition-colors"
                  title="Move down"
                  aria-label="Move reference image {slot + 1} down"
                  disabled={slot >= slotCount - 1}
                  onclick={() => swapSlots(slot, slot + 1)}
                >↓</button>
              </div>
            {/if}
          </div>
        {:else}
          <span class="text-xs text-neutral-400 block mb-1.5">
            {locale.t("generation.image_edit.reference_image")}<InfoTip text={referenceTip} />
          </span>
        {/if}
        <input
          bind:this={fileInputs[slot]}
          type="file"
          accept="image/*"
          multiple={slotCount > 1}
          class="hidden"
          onchange={async (e) => {
            const input = e.currentTarget as HTMLInputElement;
            const files = Array.from(input.files ?? []);
            input.value = "";
            for (let i = 0; i < files.length && slot + i < slotCount; i++) {
              await uploadToSlot(slot + i, files[i]);
            }
          }}
        />
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          role={isEmpty ? "button" : undefined}
          tabindex={isEmpty ? 0 : undefined}
          data-drop-zone={`image-edit-${slot}`}
          use:bindTauriSlotDrop={slot}
          class="relative rounded-lg border border-dashed bg-neutral-800/40 min-h-[100px] flex flex-col items-center justify-center p-3 transition-colors {isEmpty ? 'cursor-pointer' : ''} {dropSlot ===
          slot
            ? 'border-indigo-500 bg-indigo-500/10'
            : 'border-neutral-600 hover:border-neutral-500'}"
          onclick={() => {
            if (isEmpty) openFilePicker(slot);
          }}
          onkeydown={(e) => {
            if (!isEmpty || e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openFilePicker(slot);
            }
          }}
          onmouseenter={() => (pasteSlot = slot)}
          onmouseleave={() => {
            if (pasteSlot === slot) pasteSlot = null;
          }}
          ondragenter={(e) => {
            e.preventDefault();
            dropSlot = slot;
          }}
          ondragover={(e) => e.preventDefault()}
          ondragleave={(e) => {
            if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
            if (dropSlot === slot) dropSlot = null;
          }}
          ondrop={async (e) => {
            e.preventDefault();
            dropSlot = null;
            const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
              f.type.startsWith("image/"),
            );
            if (files.length === 0) return;
            for (let i = 0; i < files.length && slot + i < slotCount; i++) {
              await uploadToSlot(slot + i, files[i]);
            }
          }}
        >
          {#if !isEmpty}
            {#if preview}
              <img src={preview} alt="" class="max-h-32 rounded object-contain mb-2" />
            {:else if filename}
              <p class="max-w-full truncate text-[11px] text-neutral-300 mb-2" title={filename}>
                {filename}
              </p>
            {:else}
              <p class="text-[11px] text-neutral-500 mb-2">
                {locale.t("generation.image_edit.reference_set")}
              </p>
            {/if}
            <div class="flex items-center gap-3">
              <button
                type="button"
                class="text-xs text-indigo-400 hover:text-indigo-300"
                onclick={(e) => {
                  e.stopPropagation();
                  openFilePicker(slot);
                }}
              >
                {locale.t("generation.controlnet.replace")}
              </button>
              <button
                type="button"
                class="text-xs text-red-400 hover:text-red-300"
                onclick={(e) => {
                  e.stopPropagation();
                  clearSlot(slot);
                }}
              >
                {locale.t("common.remove")}
              </button>
            </div>
          {:else}
            <p class="text-xs text-neutral-500 text-center">
              {locale.t("generation.image_edit.drop_hint")}
              <span class="text-indigo-400 hover:text-indigo-300 ml-1">
                {locale.t("generation.image_edit.upload_prompt")}
              </span>
            </p>
            <div class="flex flex-wrap items-center justify-center gap-1.5 mt-2">
              <button
                type="button"
                class="rounded border border-neutral-700 bg-neutral-800/80 px-2 py-0.5 text-[11px] text-neutral-300 hover:border-indigo-500 hover:text-neutral-100 transition-colors"
                onclick={(e) => {
                  e.stopPropagation();
                  void handlePaste(slot);
                }}
              >
                {locale.t("common.paste")}
              </button>
              {#if slot === 0 && generation.inputImage}
                <button
                  type="button"
                  class="rounded border border-neutral-700 bg-neutral-800/80 px-2 py-0.5 text-[11px] text-neutral-300 hover:border-indigo-500 hover:text-neutral-100 transition-colors"
                  onclick={(e) => {
                    e.stopPropagation();
                    if (!generation.inputImage) return;
                    generation.setEditReference(0, generation.inputImage, canvas.referenceImageUrl ?? null);
                    generation.saveSettings();
                  }}
                >
                  Use img2img image
                </button>
              {/if}
            </div>
          {/if}
          {#if uploadingSlot === slot}
            <div
              class="absolute inset-0 flex items-center justify-center bg-neutral-900/70 rounded-lg"
            >
              <div
                class="w-5 h-5 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin"
              ></div>
            </div>
          {/if}
        </div>
      </div>
    {/each}

    {#if generation.isQwenEditPlus}
      <CameraAnglePicker />
    {/if}
  {/if}
</div>
