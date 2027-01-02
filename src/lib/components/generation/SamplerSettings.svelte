<script lang="ts">
  import { generation } from "../../stores/generation.svelte.js";
  import { progress } from "../../stores/progress.svelte.js";
  import { models } from "../../stores/models.svelte.js";
  import { locale } from "../../stores/locale.svelte.js";
  import InfoTip from "../ui/InfoTip.svelte";
  import EditableValue from "../ui/EditableValue.svelte";
  import { scrollCapture } from "../../utils/scrollCapture.js";
  import {
    NOVELAI_NOISE_SCHEDULES,
    NOVELAI_SAMPLERS,
    NOVELAI_MEDIUM_EFFORT,
  } from "../../utils/novelaiModels.js";
  import { connection } from "../../stores/connection.svelte.js";
  import { checkNodeAvailable, downloadModel, getWatermarkStatus, prepareWatermark } from "../../utils/api.js";
  import { gallery } from "../../stores/gallery.svelte.js";
  import { ipcListen } from "../../utils/ipc.js";
  import {
    KREA_FEW_STEP_LORAS,
    KREA_TURBO_CFG,
    KREA_TURBO_SAMPLER,
    KREA_TURBO_SCHEDULER,
    activeKreaTurboSteps,
    installedKreaFewStepLora,
    kreaFewStepLoraFor,
    type KreaTurboSteps,
  } from "../../utils/kreaFewStep.js";
  import { onMount } from "svelte";

  interface Props {
    showBatchSize?: boolean;
    showSeed?: boolean;
  }
  let { showBatchSize = true, showSeed = true }: Props = $props();

  const OUTPUT_OPEN_KEY = "mooshieui.sampler.outputOpen.v1";
  let outputOpen = $state(typeof window !== "undefined" && localStorage.getItem(OUTPUT_OPEN_KEY) === "true");
  $effect(() => {
    try { localStorage.setItem(OUTPUT_OPEN_KEY, String(outputOpen)); } catch {}
  });
  const formatSummary = $derived(
    generation.outputFormat === "png"
      ? locale.t('generation.sampler.format_png')
      : generation.outputFormat === "jxl"
        ? locale.t('generation.sampler.format_jxl')
        : locale.t('generation.sampler.format_webp')
  );
  const bitDepthSummary = $derived(
    generation.outputBitDepth === "8bit"
      ? locale.t('generation.sampler.bit_8')
      : locale.t('generation.sampler.bit_16')
  );

  const DMD2_FILENAME = "dmd2_sdxl_4step_lora_fp16.safetensors";
  const DMD2_URL =
    "https://huggingface.co/tianweiy/DMD2/resolve/main/dmd2_sdxl_4step_lora_fp16.safetensors";

  let dmd2Downloading = $state(false);
  let dmd2DownloadError = $state<string | null>(null);
  let dmd2DlBytes = $state(0);
  let dmd2DlTotal = $state(0);
  const dmd2DlPercent = $derived(dmd2DlTotal > 0 ? Math.round((dmd2DlBytes / dmd2DlTotal) * 100) : 0);
  const dmd2Enabled = $derived(
    generation.loras.some((l) => l.name === DMD2_FILENAME && l.enabled)
  );

  const isKreaTurbo = $derived(generation.modelFamily === "krea2" && generation.hasTurboModelVariant);
  const kreaSteps = $derived(activeKreaTurboSteps(generation.loras));
  let kreaRecOpen = $state(true);
  let kreaDownloadingFile = $state<string | null>(null);
  let kreaDownloadError = $state<string | null>(null);
  let kreaDlBytes = $state(0);
  let kreaDlTotal = $state(0);
  const kreaDlPercent = $derived(kreaDlTotal > 0 ? Math.round((kreaDlBytes / kreaDlTotal) * 100) : 0);

  // NAG and APG are core ComfyUI guidance patchers, but they are recent
  // additions: an older ComfyUI has neither class and the workflow would fail
  // at sampling time instead of at build time. Probe by input signature, not
  // just by name, so a same-named third-party node cannot pass for core's
  // (the AnimaLLLiteApply collision in #522 is the precedent).
  const NAG_NODE_CLASS = "NAGuidance";
  const NAG_NODE_INPUTS = ["nag_scale", "nag_alpha", "nag_tau"];
  const APG_NODE_CLASS = "APG";
  const APG_NODE_INPUTS = ["eta", "norm_threshold", "momentum"];
  const SPARSE_ATTN_NODE_CLASS = "BlockSparseAttention";
  const SPARSE_ATTN_NODE_INPUTS = ["selection", "min_tokens", "sink_conditioning"];
  const EASYCACHE_NODE_CLASS = "EasyCache";
  const EASYCACHE_NODE_INPUTS = ["reuse_threshold", "start_percent", "end_percent"];
  const TORCH_COMPILE_NODE_CLASS = "TorchCompileModel";
  const TORCH_COMPILE_NODE_INPUTS = ["backend"];
  const SEAMLESS_TILING_NODE_CLASS = "SeamlessTiling";
  const SEAMLESS_TILING_NODE_INPUTS = ["tile_x", "tile_y"];

  // null = not probed yet. An unreachable ComfyUI must not read as
  // "unsupported", or the notes below would fire while merely disconnected.
  let nagAvailable = $state<boolean | null>(null);
  let apgAvailable = $state<boolean | null>(null);
  let sparseAttnAvailable = $state<boolean | null>(null);
  let easycacheAvailable = $state<boolean | null>(null);
  let torchCompileAvailable = $state<boolean | null>(null);
  let seamlessTilingAvailable = $state<boolean | null>(null);

  $effect(() => {
    if (!connection.connected) return;
    void (async () => {
      const [nag, apg, sparse, easy, compile, tiling] = await Promise.all([
        checkNodeAvailable(NAG_NODE_CLASS, NAG_NODE_INPUTS).catch(() => null),
        checkNodeAvailable(APG_NODE_CLASS, APG_NODE_INPUTS).catch(() => null),
        checkNodeAvailable(SPARSE_ATTN_NODE_CLASS, SPARSE_ATTN_NODE_INPUTS).catch(() => null),
        checkNodeAvailable(EASYCACHE_NODE_CLASS, EASYCACHE_NODE_INPUTS).catch(() => null),
        checkNodeAvailable(TORCH_COMPILE_NODE_CLASS, TORCH_COMPILE_NODE_INPUTS).catch(() => null),
        checkNodeAvailable(SEAMLESS_TILING_NODE_CLASS, SEAMLESS_TILING_NODE_INPUTS).catch(() => null),
      ]);
      nagAvailable = nag;
      apgAvailable = apg;
      sparseAttnAvailable = sparse;
      easycacheAvailable = easy;
      torchCompileAvailable = compile;
      seamlessTilingAvailable = tiling;
      // A setting persisted from another install would still inject the node
      // and break the run, so clear it once the probe says it is missing.
      let cleared = false;
      if (nag === false && generation.nagEnabled) {
        generation.nagEnabled = false;
        cleared = true;
      }
      if (apg === false && generation.apgEnabled) {
        generation.apgEnabled = false;
        cleared = true;
      }
      if (sparse === false && generation.sparseAttention !== "") {
        generation.sparseAttention = "";
        cleared = true;
      }
      if (easy === false && generation.easycacheEnabled) {
        generation.easycacheEnabled = false;
        cleared = true;
      }
      if (compile === false && generation.torchCompileEnabled) {
        generation.torchCompileEnabled = false;
        cleared = true;
      }
      if (tiling === false && generation.seamlessTiling !== "off") {
        generation.seamlessTiling = "off";
        cleared = true;
      }
      if (cleared) generation.saveSettings();
    })();
  });

  onMount(async () => {
    await ipcListen("download:progress", (event: any) => {
      const data = event.payload as { filename: string; downloaded: number; total: number; done: boolean };
      if (data.filename === kreaDownloadingFile) {
        if (data.done) {
          kreaDlBytes = 0;
          kreaDlTotal = 0;
        } else {
          kreaDlBytes = data.downloaded;
          kreaDlTotal = data.total;
        }
      } else if (data.filename === DMD2_FILENAME) {
        if (data.done) {
          dmd2DlBytes = 0;
          dmd2DlTotal = 0;
        } else {
          dmd2DlBytes = data.downloaded;
          dmd2DlTotal = data.total;
        }
      }
    });
  });

  async function toggleDmd2() {
    const idx = generation.loras.findIndex((l) => l.name === DMD2_FILENAME);

    if (dmd2Enabled) {
      if (idx >= 0) generation.toggleLora(idx);
      return;
    }

    if (!models.loras.includes(DMD2_FILENAME)) {
      dmd2Downloading = true;
      dmd2DownloadError = null;
      try {
        await downloadModel(DMD2_URL, "loras", DMD2_FILENAME);
        await models.refresh();
      } catch (e) {
        dmd2DownloadError = `${e}`;
        dmd2Downloading = false;
        return;
      }
      dmd2Downloading = false;
    }

    if (idx >= 0) {
      generation.toggleLora(idx);
    } else {
      generation.loras = [
        ...generation.loras,
        { name: DMD2_FILENAME, strength_model: 1.0, strength_clip: 1.0, enabled: true },
      ];
    }

    // DMD2 is a distilled few-step LoRA: it only works at these settings.
    generation.steps = 4;
    generation.cfg = 1.0;
    generation.samplerName = "lcm";
    generation.scheduler = "sgm_uniform";
  }

  /**
   * Swaps the Krea 2 Turbo few-step LoRA in the LoRA list and writes the
   * upstream settings for that step count. 8 is stock Turbo with no adapter.
   */
  async function setKreaSteps(steps: KreaTurboSteps) {
    if (kreaDownloadingFile) return;
    kreaDownloadError = null;
    let loraName: string | null = null;
    const lora = KREA_FEW_STEP_LORAS.find((l) => l.steps === steps);
    if (lora) {
      loraName = installedKreaFewStepLora(lora, models.loras) ?? null;
      if (!loraName) {
        kreaDownloadingFile = lora.filename;
        try {
          await downloadModel(lora.url, "loras", lora.filename);
          await models.refresh();
        } catch (e) {
          kreaDownloadError = `${e}`;
          return;
        } finally {
          kreaDownloadingFile = null;
        }
        loraName = lora.filename;
      }
    }

    const others = generation.loras.filter((l) => !kreaFewStepLoraFor(l.name));
    generation.loras = loraName
      ? [...others, { name: loraName, strength_model: 1.0, strength_clip: 1.0, enabled: true }]
      : others;
    generation.steps = steps;
    generation.cfg = KREA_TURBO_CFG;
    generation.samplerName = KREA_TURBO_SAMPLER;
    generation.scheduler = KREA_TURBO_SCHEDULER;
    generation.saveSettings();
  }

  let randomSeed = $derived(generation.seed === "-1");
  let dmd2RecOpen = $state(false);

  let watermarkPreparing = $state(false);

  /** Turning the watermark on downloads its models the first time. */
  async function setWatermark(on: boolean) {
    if (!on) {
      generation.invisibleWatermark = false;
      generation.saveSettings();
      return;
    }
    watermarkPreparing = true;
    try {
      const ready = (await getWatermarkStatus()) || (await prepareWatermark());
      generation.invisibleWatermark = ready;
      if (!ready) gallery.showToast(locale.t('generation.sampler.watermark_failed'), "error");
    } catch (e) {
      console.error("Watermark setup failed:", e);
      generation.invisibleWatermark = false;
      gallery.showToast(locale.t('generation.sampler.watermark_failed'), "error");
    } finally {
      watermarkPreparing = false;
      generation.saveSettings();
    }
  }
</script>

<div class="space-y-3">
  {#if !generation.isNovelAi && isKreaTurbo}
    <div class="rounded-lg border border-neutral-700 bg-neutral-900/60 overflow-hidden">
      <button
        class="w-full flex items-center justify-between px-2.5 py-2 text-left"
        onclick={() => (kreaRecOpen = !kreaRecOpen)}
      >
        <p class="text-xs text-neutral-200 font-medium">{locale.t('generation.sampler.krea_steps_title')}</p>
        <svg class="w-3 h-3 text-neutral-400 shrink-0 transition-transform {kreaRecOpen ? '' : '-rotate-90'}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      {#if kreaRecOpen}
        <div class="px-2.5 pb-2.5 space-y-2">
          <div class="grid grid-cols-3 gap-1" role="radiogroup" aria-label={locale.t('generation.sampler.krea_steps_title')}>
            {#each [8, 4, 2] as const as option (option)}
              <button
                type="button"
                role="radio"
                aria-checked={kreaSteps === option}
                class="px-2 py-1 text-[11px] rounded border transition-colors {kreaSteps === option
                  ? 'border-neutral-500 bg-neutral-700 text-neutral-50'
                  : 'border-neutral-700 text-neutral-300 hover:border-neutral-500'}"
                disabled={kreaDownloadingFile !== null}
                onclick={() => setKreaSteps(option)}
                title={locale.t(`generation.sampler.krea_steps_${option}_hint`)}
              >
                {locale.t(`generation.sampler.krea_steps_${option}`)}
              </button>
            {/each}
          </div>
        </div>
        {#if kreaDownloadingFile}
          <div class="mx-2.5 mb-2.5 bg-neutral-900/60 rounded-lg px-3 py-2">
            <div class="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
              <span class="truncate mr-2">{locale.t('generation.sampler.krea_steps_downloading')}</span>
              {#if kreaDlTotal > 0}
                <span class="shrink-0 tabular-nums">{locale.formatBytes(kreaDlBytes)} / {locale.formatBytes(kreaDlTotal)} ({kreaDlPercent}%)</span>
              {/if}
            </div>
            <div class="w-full bg-neutral-700 rounded-full h-1.5 overflow-hidden">
              {#if kreaDlTotal > 0}
                <div class="bg-indigo-400 h-full rounded-full transition-[width] duration-300 ease-out" style="width: {kreaDlPercent}%"></div>
              {:else}
                <div class="bg-indigo-400 h-full rounded-full w-1/3 animate-pulse"></div>
              {/if}
            </div>
          </div>
        {/if}
        {#if kreaDownloadError}
          <p class="text-xs text-red-400 mx-2.5 mb-2.5">{kreaDownloadError}</p>
        {/if}
      {/if}
    </div>
  {/if}

  {#if !generation.isNovelAi && generation.isSdxlLike}
    <div class="rounded-lg border border-neutral-700 bg-neutral-900/60 overflow-hidden">
      <button
        class="w-full flex items-center justify-between px-2.5 py-2 text-left"
        onclick={() => (dmd2RecOpen = !dmd2RecOpen)}
      >
        <p class="text-xs text-neutral-200 font-medium">{locale.t('generation.sampler.dmd2_title')}</p>
        <svg class="w-3 h-3 text-neutral-400 shrink-0 transition-transform {dmd2RecOpen ? '' : '-rotate-90'}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      {#if dmd2RecOpen}
        <div class="flex items-center justify-between gap-2 px-2.5 pb-2.5">
          <label class="text-[11px] text-neutral-300">
            {locale.t('generation.sampler.dmd2_toggle')}<InfoTip text={locale.t('generation.sampler.dmd2_tip')} />
          </label>
          <button
            class="relative w-10 h-5 rounded-full transition-colors shrink-0 {dmd2Enabled
              ? 'bg-indigo-600'
              : 'bg-neutral-700'}"
            onclick={toggleDmd2}
            disabled={dmd2Downloading}
            role="switch"
            aria-checked={dmd2Enabled}
            aria-label={locale.t('generation.sampler.dmd2_toggle')}
          >
            <span
              class="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform {dmd2Enabled
                ? 'translate-x-5'
                : ''}"
            ></span>
          </button>
        </div>
        {#if dmd2Downloading}
          <div class="mx-2.5 mb-2.5 bg-neutral-900/60 rounded-lg px-3 py-2">
            <div class="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
              <span class="truncate mr-2">{locale.t('generation.sampler.dmd2_downloading')}</span>
              {#if dmd2DlTotal > 0}
                <span class="shrink-0 tabular-nums">{locale.formatBytes(dmd2DlBytes)} / {locale.formatBytes(dmd2DlTotal)} ({dmd2DlPercent}%)</span>
              {/if}
            </div>
            <div class="w-full bg-neutral-700 rounded-full h-1.5 overflow-hidden">
              {#if dmd2DlTotal > 0}
                <div class="bg-indigo-400 h-full rounded-full transition-[width] duration-300 ease-out" style="width: {dmd2DlPercent}%"></div>
              {:else}
                <div class="bg-indigo-400 h-full rounded-full w-1/3 animate-pulse"></div>
              {/if}
            </div>
          </div>
        {/if}
        {#if dmd2DownloadError}
          <p class="text-xs text-red-400 mx-2.5 mb-2.5">{dmd2DownloadError}</p>
        {/if}
      {/if}
    </div>
  {/if}

  <!-- Sampler + Scheduler -->
  <div class="grid grid-cols-2 gap-2">
    {#if generation.isNovelAi}
      <!-- NovelAI ignores the ComfyUI sampler and scheduler: it takes its own
           pair, sent in the `novelai` block. Showing the local controls here
           would report settings that never reach the request. -->
      <div>
        <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.label')}<InfoTip text={locale.t('generation.sampler.label_tip')} /></label>
        <!-- Medium effort pins the sampler; the stored pick waits for High. -->
        <select
          value={generation.novelAiMediumEffort ? NOVELAI_MEDIUM_EFFORT.sampler : generation.novelaiSettings.sampler}
          disabled={generation.novelAiMediumEffort}
          title={generation.novelAiMediumEffort ? locale.t('generation.sampler.novelai_medium_fixed') : undefined}
          onchange={(e) => generation.updateNovelAiSettings({ sampler: e.currentTarget.value })}
          class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {#each NOVELAI_SAMPLERS as s (s.value)}
            <option value={s.value}>{s.label}</option>
          {/each}
        </select>
      </div>
      <div>
        <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.noise_schedule')}<InfoTip text={locale.t('generation.sampler.noise_schedule_tip')} /></label>
        <select
          value={generation.novelaiSettings.noise_schedule}
          onchange={(e) => generation.updateNovelAiSettings({ noise_schedule: e.currentTarget.value })}
          class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors"
        >
          {#each NOVELAI_NOISE_SCHEDULES as s (s.value)}
            <option value={s.value}>{s.label}</option>
          {/each}
        </select>
      </div>
    {:else}
      <div>
        <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.label')}<InfoTip text={locale.t('generation.sampler.label_tip')} /></label>
        <select
          bind:value={generation.samplerName}
          class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors"
        >
          {#each models.samplers as s}
            <option value={s}>{s}</option>
          {/each}
        </select>
      </div>
      <div>
        <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.scheduler')}<InfoTip text={locale.t('generation.sampler.scheduler_tip')} /></label>
        <select
          bind:value={generation.scheduler}
          disabled={generation.isFlux2}
          class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {#each models.schedulers as s}
            <option value={s}>{s}</option>
          {/each}
        </select>
        {#if generation.isFlux2}
          <p class="mt-1 text-[10px] text-neutral-500">{locale.t('generation.sampler.scheduler_flux2_note')}</p>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Steps + CFG side-by-side -->
  <div class="grid grid-cols-2 gap-2">
    <div use:scrollCapture>
      {#if generation.isNovelAi && generation.novelAiMediumEffort}
        <!-- Medium effort pins 14 steps. The slider keeps its value for High. -->
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>{locale.t('generation.sampler.steps')}<InfoTip text={locale.t('generation.sampler.novelai_medium_fixed')} /></span>
          <span class="text-neutral-300">{generation.novelAiSteps}</span>
        </label>
        <input
          type="range"
          value={generation.novelAiSteps}
          min="1"
          max="150"
          step="1"
          disabled
          class="w-full accent-indigo-500 opacity-50 cursor-not-allowed"
        />
      {:else}
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>{locale.t('generation.sampler.steps')}<InfoTip text={locale.t('generation.sampler.steps_tip')} /></span>
          <EditableValue value={generation.steps} min={1} max={150} step={1} onchange={(v) => generation.steps = v} />
        </label>
        <input
          type="range"
          bind:value={generation.steps}
          min="1"
          max="150"
          step="1"
          class="w-full accent-indigo-500"
        />
      {/if}
    </div>
    <div use:scrollCapture>
      <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
        <span>{generation.isNovelAi ? locale.t('generation.sampler.guidance') : locale.t('generation.sampler.cfg')}<InfoTip text={locale.t('generation.sampler.cfg_tip')} /></span>
        <EditableValue value={generation.cfg} min={0} max={30} step={0.1} decimals={1} onchange={(v) => generation.cfg = v} />
      </label>
      <input
        type="range"
        bind:value={generation.cfg}
        min="0"
        max="30"
        step="0.1"
        class="w-full accent-indigo-500"
      />
    </div>
  </div>

  <!-- Seed + Batch Size -->
  {#if showSeed || showBatchSize}
  <div class="grid {showSeed && showBatchSize ? 'grid-cols-2' : 'grid-cols-1'} gap-2">
    {#if showSeed}
    <div>
      <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
        <span>{locale.t('generation.sampler.seed')}<InfoTip text={locale.t('generation.sampler.seed_tip')} /></span>
        <div class="flex items-center gap-1">
          {#if progress.lastCompletedSeed != null}
            <button
              class="text-[10px] px-1.5 py-0.5 rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
              onclick={() => (generation.seed = progress.lastCompletedSeed!)}
              title={locale.t('generation.sampler.seed_use_last_tip')}
            >
              {locale.t('generation.sampler.seed_use_last')}
            </button>
          {/if}
          <button
            class="text-[10px] px-1.5 py-0.5 rounded {randomSeed
              ? 'text-neutral-100 font-medium bg-neutral-800'
              : 'text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'} transition-colors"
            onclick={() => (generation.seed = randomSeed ? (progress.lastCompletedSeed ?? "0") : "-1")}
          >
            {locale.t('generation.sampler.seed_random')}
          </button>
        </div>
      </label>
      <!-- Single editable box: shows "Random" as a placeholder when RNG is on, and
           typing a value switches off RNG automatically — no need to toggle first (#394).
           type="text": a number input would round 63-bit seeds past 2^53. -->
      <input
        type="text"
        inputmode="numeric"
        value={randomSeed ? '' : generation.seed}
        placeholder={locale.t('generation.sampler.random_display')}
        oninput={(e) => {
          const digits = e.currentTarget.value.replace(/\D/g, '');
          if (e.currentTarget.value !== digits) e.currentTarget.value = digits;
          generation.seed = digits === '' ? "-1" : digits;
        }}
        class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors"
      />
    </div>
    {/if}
    {#if showBatchSize}
    <div use:scrollCapture>
      <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
        <span>{locale.t('generation.sampler.batch')}<InfoTip text={locale.t('generation.sampler.batch_tip')} /></span>
        <EditableValue value={generation.batchSize} min={1} max={8} step={1} onchange={(v) => generation.batchSize = v} />
      </label>
      <input
        type="range"
        bind:value={generation.batchSize}
        min="1"
        max="8"
        step="1"
        class="w-full accent-indigo-500"
      />
    </div>
    {/if}
  </div>
  {/if}

  <!-- Collapsible Output summary row (Format · Bit Depth · Watermark) -->
  <div>
    <button
      type="button"
      onclick={() => (outputOpen = !outputOpen)}
      aria-expanded={outputOpen}
      class="w-full flex items-center justify-between rounded-lg border border-neutral-700 bg-neutral-800/60 px-2.5 py-1.5 text-xs hover:border-neutral-500 transition-colors"
    >
      <span class="text-neutral-400">{locale.t('generation.sampler.output_section')}</span>
      <span class="inline-flex items-center gap-1.5 text-neutral-200">
        <span>{formatSummary} · {bitDepthSummary}{generation.invisibleWatermark ? ` · ${locale.t('generation.sampler.watermark')}` : ''}</span>
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 text-neutral-500 transition-transform {outputOpen ? '' : '-rotate-90'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      </span>
    </button>

    {#if outputOpen}
      <div class="mt-2 space-y-2 rounded-lg border border-neutral-700 bg-neutral-900/50 p-2.5">
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.bit_depth')}<InfoTip text={locale.t('generation.sampler.bit_depth_tip')} /></label>
            <div class="grid grid-cols-2 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900/60">
              {#each ["8bit", "16bit"] as depth, i}
                {@const depthLocked = depth === "16bit" && generation.outputFormat === "webp"}
                <button
                  disabled={depthLocked}
                  title={depthLocked ? locale.t('generation.sampler.bit_16_webp_disabled') : undefined}
                  class="py-1 text-[11px] transition-colors {i === 0 ? 'border-r border-neutral-700' : ''} {generation.outputBitDepth === depth
                    ? 'bg-neutral-700 text-neutral-50 font-medium'
                    : 'text-neutral-400 hover:bg-neutral-800'} {depthLocked ? 'opacity-40 cursor-not-allowed hover:bg-transparent' : ''}"
                  onclick={() => generation.outputBitDepth = depth as "8bit" | "16bit"}
                >
                  {depth === "8bit" ? locale.t('generation.sampler.bit_8') : locale.t('generation.sampler.bit_16')}
                </button>
              {/each}
            </div>
          </div>
          <div>
            <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.output_format')}<InfoTip text={locale.t('generation.sampler.output_format_tip')} /></label>
            <div class="grid grid-cols-3 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900/60">
              {#each ["png", "jxl", "webp"] as fmt, i}
                <button
                  class="py-1 text-[11px] transition-colors {i < 2 ? 'border-r border-neutral-700' : ''} {generation.outputFormat === fmt
                    ? 'bg-neutral-700 text-neutral-50 font-medium'
                    : 'text-neutral-400 hover:bg-neutral-800'}"
                  onclick={() => {
                    generation.outputFormat = fmt as "png" | "jxl" | "webp";
                    // Lossless WebP (VP8L) has no 16-bit variant, so keep the pair valid.
                    if (fmt === "webp") generation.outputBitDepth = "8bit";
                  }}
                >
                  {fmt === "png"
                    ? locale.t('generation.sampler.format_png')
                    : fmt === "jxl"
                      ? locale.t('generation.sampler.format_jxl')
                      : locale.t('generation.sampler.format_webp')}
                </button>
              {/each}
            </div>
          </div>
        </div>
        <div>
          <label class="block text-xs text-neutral-400 mb-1">{locale.t('generation.sampler.watermark')}<InfoTip text={locale.t('generation.sampler.watermark_tip')} /></label>
          <div class="grid grid-cols-2 overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900/60">
            {#each [[false, locale.t('generation.sampler.watermark_off')], [true, locale.t('generation.sampler.watermark_on')]] as [value, label], i}
              <button
                class="py-1 text-[11px] transition-colors disabled:opacity-60 {i === 0 ? 'border-r border-neutral-700' : ''} {generation.invisibleWatermark === value
                  ? 'bg-neutral-700 text-neutral-50 font-medium'
                  : 'text-neutral-400 hover:bg-neutral-800'}"
                disabled={watermarkPreparing}
                onclick={() => setWatermark(value as boolean)}
              >
                {value && watermarkPreparing ? '…' : label}
              </button>
            {/each}
          </div>
        </div>
      </div>
    {/if}
  </div>

  <!-- Smart Guidance toggle (hidden for Flux models which use FluxGuidance, and NovelAI which has no ComfyUI guidance hook) -->
  {#if generation.isFlux || generation.isFluxKontext}
    <div use:scrollCapture>
      <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
        <span>{locale.t('generation.sampler.flux_guidance_label')}<InfoTip text={locale.t('generation.sampler.flux_guidance_tip')} /></span>
        <EditableValue value={generation.fluxGuidance} min={0} max={10} step={0.1} decimals={1} onchange={(v) => generation.fluxGuidance = v} />
      </label>
      <input
        type="range"
        bind:value={generation.fluxGuidance}
        min="0"
        max="10"
        step="0.1"
        class="w-full accent-indigo-500"
      />
    </div>
  {:else if !generation.isNovelAi}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="smart-guidance"
        bind:checked={generation.smartGuidance}
        class="w-4 h-4 accent-indigo-500 rounded"
      />
      <label for="smart-guidance" class="text-xs text-neutral-400">
        {locale.t('generation.sampler.smart_guidance_label')}<InfoTip text={locale.t('generation.sampler.smart_guidance_tip')} />
      </label>
    </div>
  {/if}

  <!-- RescaleCFG: v-pred checkpoints oversaturate at normal CFG without a
       per-step rescale of the guidance vector, so it defaults on and only
       shows when the active model is detected as v-prediction. -->
  {#if !generation.isNovelAi && generation.isVpredModel}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="vpred-rescale-cfg"
        bind:checked={generation.vpredRescaleCfg}
        onchange={() => generation.saveSettings()}
        class="w-4 h-4 accent-indigo-500 rounded"
      />
      <label for="vpred-rescale-cfg" class="text-xs text-neutral-400">
        {locale.t('generation.sampler.vpred_rescale_label')}<InfoTip text={locale.t('generation.sampler.vpred_rescale_tip')} />
      </label>
    </div>
    {#if generation.vpredRescaleCfg}
      <div use:scrollCapture>
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>{locale.t('generation.sampler.vpred_rescale_multiplier')}<InfoTip text={locale.t('generation.sampler.vpred_rescale_multiplier_tip')} /></span>
          <EditableValue value={generation.vpredRescaleCfgMultiplier} min={0} max={1} step={0.05} decimals={2} onchange={(v) => { generation.vpredRescaleCfgMultiplier = v; generation.saveSettings(); }} />
        </label>
        <input
          type="range"
          bind:value={generation.vpredRescaleCfgMultiplier}
          onchange={() => generation.saveSettings()}
          min="0"
          max="1"
          step="0.05"
          class="w-full accent-indigo-500"
        />
      </div>
    {/if}
  {/if}

  <!-- NAG + APG: core ComfyUI guidance patchers, SDXL-family only. -->
  {#if !generation.isNovelAi && generation.isSdxlLike}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="nag-enabled"
        bind:checked={generation.nagEnabled}
        onchange={() => generation.saveSettings()}
        disabled={nagAvailable === false}
        class="w-4 h-4 accent-indigo-500 rounded disabled:opacity-40 disabled:cursor-not-allowed"
      />
      <label for="nag-enabled" class="text-xs {nagAvailable === false ? 'text-neutral-600' : 'text-neutral-400'}">
        {locale.t('generation.sampler.nag_label')}<InfoTip text={locale.t('generation.sampler.nag_tip')} />
      </label>
    </div>
    {#if nagAvailable === false}
      <p class="text-[10px] text-amber-400 -mt-1">{locale.t('generation.sampler.nag_unavailable')}</p>
    {/if}
    {#if generation.nagEnabled}
      <div use:scrollCapture>
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>{locale.t('generation.sampler.nag_scale')}<InfoTip text={locale.t('generation.sampler.nag_scale_tip')} /></span>
          <EditableValue value={generation.nagScale} min={0} max={20} step={0.5} decimals={1} onchange={(v) => { generation.nagScale = v; generation.saveSettings(); }} />
        </label>
        <input
          type="range"
          bind:value={generation.nagScale}
          onchange={() => generation.saveSettings()}
          min="0"
          max="20"
          step="0.5"
          class="w-full accent-indigo-500"
        />
      </div>
    {/if}

    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="apg-enabled"
        bind:checked={generation.apgEnabled}
        onchange={() => generation.saveSettings()}
        disabled={apgAvailable === false}
        class="w-4 h-4 accent-indigo-500 rounded disabled:opacity-40 disabled:cursor-not-allowed"
      />
      <label for="apg-enabled" class="text-xs {apgAvailable === false ? 'text-neutral-600' : 'text-neutral-400'}">
        {locale.t('generation.sampler.apg_label')}<InfoTip text={locale.t('generation.sampler.apg_tip')} />
      </label>
    </div>
    {#if apgAvailable === false}
      <p class="text-[10px] text-amber-400 -mt-1">{locale.t('generation.sampler.apg_unavailable')}</p>
    {/if}
    {#if generation.apgEnabled}
      {#if generation.cfg <= 1.0}
        <p class="text-[10px] text-amber-400 -mt-1">{locale.t('generation.sampler.apg_cfg1_note')}</p>
      {/if}
      <div use:scrollCapture>
        <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
          <span>{locale.t('generation.sampler.apg_norm_threshold')}<InfoTip text={locale.t('generation.sampler.apg_norm_threshold_tip')} /></span>
          <EditableValue value={generation.apgNormThreshold} min={0} max={20} step={0.5} decimals={1} onchange={(v) => { generation.apgNormThreshold = v; generation.saveSettings(); }} />
        </label>
        <input
          type="range"
          bind:value={generation.apgNormThreshold}
          onchange={() => generation.saveSettings()}
          min="0"
          max="20"
          step="0.5"
          class="w-full accent-indigo-500"
        />
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div use:scrollCapture>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>{locale.t('generation.sampler.apg_eta')}<InfoTip text={locale.t('generation.sampler.apg_eta_tip')} /></span>
            <EditableValue value={generation.apgEta} min={-2} max={2} step={0.05} decimals={2} onchange={(v) => { generation.apgEta = v; generation.saveSettings(); }} />
          </label>
          <input
            type="range"
            bind:value={generation.apgEta}
            onchange={() => generation.saveSettings()}
            min="-2"
            max="2"
            step="0.05"
            class="w-full accent-indigo-500"
          />
        </div>
        <div use:scrollCapture>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>{locale.t('generation.sampler.apg_momentum')}<InfoTip text={locale.t('generation.sampler.apg_momentum_tip')} /></span>
            <EditableValue value={generation.apgMomentum} min={-0.5} max={0.5} step={0.05} decimals={2} onchange={(v) => { generation.apgMomentum = v; generation.saveSettings(); }} />
          </label>
          <input
            type="range"
            bind:value={generation.apgMomentum}
            onchange={() => generation.saveSettings()}
            min="-0.5"
            max="0.5"
            step="0.05"
            class="w-full accent-indigo-500"
          />
        </div>
      </div>
    {/if}
  {/if}

  {#if generation.isAnima}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        id="anima-teacache"
        bind:checked={generation.animaTeacacheEnabled}
        onchange={() => {
          if (generation.animaTeacacheEnabled) generation.easycacheEnabled = false;
          generation.saveSettings();
        }}
        disabled={generation.pauseResumeActive}
        class="w-4 h-4 accent-indigo-500 rounded disabled:opacity-50"
      />
      <label for="anima-teacache" class="text-xs {generation.pauseResumeActive ? 'text-neutral-600' : 'text-neutral-400'}">
        {locale.t('generation.sampler.anima_teacache_label')}<InfoTip text={locale.t('generation.sampler.anima_teacache_tip')} />
      </label>
    </div>
    {#if generation.pauseResumeActive}
      <p class="text-[11px] text-amber-400/90">{locale.t('generation.pause.teacache_disabled')}</p>
    {/if}
  {/if}

  {#if !generation.isNovelAi && !generation.isComfyPartner}
    {@const imageSparseMode = generation.sparseAttention === "vsa" ? "" : generation.sparseAttention}
    <div class="space-y-2">
      <div>
        <label for="sparse-attention" class="flex items-center text-xs {sparseAttnAvailable === false ? 'text-neutral-600' : 'text-neutral-400'} mb-1">
          {locale.t('generation.sampler.sparse_attention')}<InfoTip text={locale.t('generation.sampler.sparse_attention_tip')} />
        </label>
        <select
          id="sparse-attention"
          value={imageSparseMode}
          disabled={sparseAttnAvailable === false}
          onchange={(e) => {
            generation.setSparseAttention((e.currentTarget as HTMLSelectElement).value as "" | "spark-attn" | "sol-attn");
          }}
          class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <option value="">{locale.t('generation.sampler.sparse_attention_off')}</option>
          <option value="spark-attn">{locale.t('generation.sampler.sparse_attention_spark')}</option>
          <option value="sol-attn">{locale.t('generation.sampler.sparse_attention_sol')}</option>
        </select>
      </div>
      {#if sparseAttnAvailable === false}
        <p class="text-[10px] text-amber-400 -mt-1">{locale.t('generation.sampler.sparse_attention_unavailable')}</p>
      {/if}
      {#if imageSparseMode === "spark-attn"}
        <div use:scrollCapture>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>{locale.t('generation.sampler.sparse_attention_keep_percent')}<InfoTip text={locale.t('generation.sampler.sparse_attention_keep_percent_tip')} /></span>
            <EditableValue value={generation.sparseAttentionKeepPercent} min={0.5} max={95} step={0.5} decimals={1} suffix="%" onchange={(v) => { generation.sparseAttentionKeepPercent = Math.max(0.5, Math.min(95, v)); generation.saveSettings(); }} />
          </label>
          <input
            type="range"
            bind:value={generation.sparseAttentionKeepPercent}
            onchange={() => generation.saveSettings()}
            min="0.5"
            max="95"
            step="0.5"
            class="w-full accent-indigo-500"
          />
        </div>
      {:else if imageSparseMode === "sol-attn"}
        <div use:scrollCapture>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>{locale.t('generation.sampler.sparse_attention_tau')}<InfoTip text={locale.t('generation.sampler.sparse_attention_tau_tip')} /></span>
            <EditableValue value={generation.sparseAttentionTau} min={0} max={4} step={0.05} decimals={2} onchange={(v) => { generation.sparseAttentionTau = Math.max(0, Math.min(4, v)); generation.saveSettings(); }} />
          </label>
          <input
            type="range"
            bind:value={generation.sparseAttentionTau}
            onchange={() => generation.saveSettings()}
            min="0"
            max="4"
            step="0.05"
            class="w-full accent-indigo-500"
          />
        </div>
      {/if}
    </div>

    <!-- EasyCache (ComfyUI v0.50.0 step-reuse caching) -->
    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          id="easycache-enabled"
          bind:checked={generation.easycacheEnabled}
          onchange={() => {
            if (generation.easycacheEnabled) generation.animaTeacacheEnabled = false;
            generation.saveSettings();
          }}
          disabled={easycacheAvailable === false || generation.pauseResumeActive || (generation.isAnima && generation.animaTeacacheEnabled)}
          class="w-4 h-4 accent-indigo-500 rounded disabled:opacity-40 disabled:cursor-not-allowed"
        />
        <label
          for="easycache-enabled"
          class="flex items-center text-xs {easycacheAvailable === false || generation.pauseResumeActive || (generation.isAnima && generation.animaTeacacheEnabled) ? 'text-neutral-600' : 'text-neutral-400'}"
        >
          {locale.t('generation.sampler.easycache_label')}<InfoTip text={locale.t('generation.sampler.easycache_tip')} />
        </label>
      </div>
      {#if generation.easycacheEnabled && !(generation.isAnima && generation.animaTeacacheEnabled)}
        <div use:scrollCapture>
          <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
            <span>{locale.t('generation.sampler.easycache_threshold')}<InfoTip text={locale.t('generation.sampler.easycache_threshold_tip')} /></span>
            <EditableValue
              value={generation.easycacheThreshold}
              min={0}
              max={3}
              step={0.01}
              decimals={2}
              onchange={(v) => {
                generation.easycacheThreshold = Math.max(0, Math.min(3, v));
                generation.saveSettings();
              }}
            />
          </label>
          <input
            type="range"
            bind:value={generation.easycacheThreshold}
            onchange={() => generation.saveSettings()}
            min="0"
            max="3"
            step="0.01"
            class="w-full accent-indigo-500"
          />
        </div>
      {/if}
    </div>

    <!-- Torch Compile (ComfyUI v0.50.0 TorchCompileModel) -->
    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          id="torch-compile-enabled"
          bind:checked={generation.torchCompileEnabled}
          onchange={() => generation.saveSettings()}
          disabled={torchCompileAvailable === false}
          class="w-4 h-4 accent-indigo-500 rounded disabled:opacity-40 disabled:cursor-not-allowed"
        />
        <label
          for="torch-compile-enabled"
          class="flex items-center text-xs {torchCompileAvailable === false ? 'text-neutral-600' : 'text-neutral-400'}"
        >
          {locale.t('generation.sampler.torch_compile_label')}<InfoTip text={locale.t('generation.sampler.torch_compile_tip')} />
        </label>
      </div>
      {#if generation.torchCompileEnabled}
        <div>
          <label for="torch-compile-backend" class="flex items-center text-xs text-neutral-400 mb-1">
            {locale.t('generation.sampler.torch_compile_backend')}
          </label>
          <select
            id="torch-compile-backend"
            bind:value={generation.torchCompileBackend}
            onchange={() => generation.saveSettings()}
            class="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-2 py-1.5 text-xs text-neutral-100 focus:outline-none focus:border-indigo-500 transition-colors"
          >
            <option value="inductor">{locale.t('generation.sampler.torch_compile_inductor')}</option>
            <option value="cudagraphs">{locale.t('generation.sampler.torch_compile_cudagraphs')}</option>
          </select>
        </div>
      {/if}
    </div>

    <!-- Seamless Tiling (ComfyUI v0.50.0 SeamlessTiling + SeamlessTilingVAE) -->
    <div>
      <span class="flex items-center text-xs {seamlessTilingAvailable === false ? 'text-neutral-600' : 'text-neutral-400'} mb-1">
        {locale.t('generation.sampler.seamless_tiling')}<InfoTip text={locale.t('generation.sampler.seamless_tiling_tip')} />
      </span>
      <div
        role="group"
        aria-label={locale.t('generation.sampler.seamless_tiling')}
        class="grid grid-cols-4 gap-1 rounded-lg border border-neutral-700 bg-neutral-900 p-0.5"
      >
        {#each [
          { value: 'off', label: locale.t('generation.sampler.seamless_tiling_off') },
          { value: 'both', label: locale.t('generation.sampler.seamless_tiling_both') },
          { value: 'x', label: locale.t('generation.sampler.seamless_tiling_x') },
          { value: 'y', label: locale.t('generation.sampler.seamless_tiling_y') },
        ] as opt}
          <button
            type="button"
            disabled={seamlessTilingAvailable === false}
            onclick={() => {
              generation.seamlessTiling = opt.value as "off" | "both" | "x" | "y";
              generation.saveSettings();
            }}
            class="px-2 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed {generation.seamlessTiling === opt.value
              ? 'bg-indigo-600 text-white'
              : 'text-neutral-300 hover:bg-neutral-800'}"
          >
            {opt.label}
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if generation.mode === "txt2img" && !generation.isNovelAi && !generation.isCascade}
    <!-- Pause at step: stop partway so prompt, CFG, sampler or LoRAs can change before the rest of the schedule runs. -->
    <div use:scrollCapture>
      <label class="flex items-center justify-between text-xs text-neutral-400 mb-1">
        <span>{locale.t('generation.pause.label')}<InfoTip text={locale.t('generation.pause.tip')} /></span>
        <EditableValue value={generation.pauseAtStep} min={0} max={Math.max(0, generation.steps - 1)} step={1} onchange={(v) => generation.pauseAtStep = v} />
      </label>
      <input
        type="range"
        bind:value={generation.pauseAtStep}
        min="0"
        max={Math.max(0, generation.steps - 1)}
        step="1"
        class="w-full accent-indigo-500"
      />
      {#if generation.pauseAtStep > 0 && generation.effectivePauseAtStep === 0}
        <p class="mt-1 text-[10px] text-amber-400/90">
          {locale.t('generation.pause.step_ignored', { min: String(generation.pausedEndStep), max: String(generation.steps) })}
        </p>
      {:else if generation.effectivePauseAtStep > 0}
        <p class="mt-1 text-[10px] text-neutral-500">
          {locale.t('generation.pause.will_pause', { step: String(generation.effectivePauseAtStep), total: String(generation.steps) })}
        </p>
      {/if}
    </div>
  {/if}

</div>
