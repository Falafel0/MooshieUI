<script lang="ts">
  import { canvas } from "../../stores/canvas.svelte.js";
  import { generation } from "../../stores/generation.svelte.js";
  import { locale } from "../../stores/locale.svelte.js";
  import { isTypingTarget } from "../../utils/shortcuts.js";

  let collapsed = $state(false);

  const visible = $derived(
    generation.mode === "inpainting" &&
      (canvas.resultQueue.length > 0 || canvas.inpaintBatchProgress.active),
  );
  const active = $derived(canvas.activePreviewResult);
  const activeIndex = $derived(
    active ? canvas.resultQueue.findIndex((r) => r.id === active.id) : -1,
  );
  const queueCount = $derived(canvas.resultQueue.length);
  const batch = $derived(canvas.inpaintBatchProgress);
  const batchTotalDisplay = $derived(batch.total !== null ? String(batch.total) : "∞");

  function handleKeydown(e: KeyboardEvent) {
    if (!visible || queueCount <= 1 || isTypingTarget(e.target)) return;
    if (document.querySelector("[data-modal-open]")) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      canvas.selectPrevInpaintResult();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      canvas.selectNextInpaintResult();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if visible}
  <div class="border-t border-neutral-700/80 bg-neutral-950/95 px-3 py-2 space-y-2">
    <!-- Header bar -->
    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onclick={() => (collapsed = !collapsed)}
        class="flex items-center gap-1.5 text-left text-xs font-medium text-neutral-100 hover:text-indigo-300 transition-colors"
        title={collapsed ? locale.t("common.expand", { section: locale.t("canvas.result.panel_title") }) : locale.t("common.collapse", { section: locale.t("canvas.result.panel_title") })}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="w-3.5 h-3.5 text-neutral-400 transition-transform {collapsed ? '-rotate-90' : ''}"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
        <span>{locale.t("canvas.result.panel_title")}</span>
        {#if queueCount > 0}
          <span class="px-1.5 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-500/40 text-[10px] font-mono tabular-nums text-indigo-200">
            {activeIndex >= 0 ? `${activeIndex + 1}/${queueCount}` : queueCount}
          </span>
        {/if}
      </button>

      {#if active?.seed}
        <span class="px-1.5 py-0.5 rounded bg-neutral-800 border border-neutral-700/80 text-[10px] font-mono tabular-nums text-neutral-300" title={locale.t("canvas.result.seed_label")}>
          #{active.seed}
        </span>
      {/if}

      {#if batch.active}
        <span class="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[10px] text-amber-200 tabular-nums">
          <span class="w-2.5 h-2.5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin"></span>
          {locale.t("canvas.result.batch_status", { current: String(batch.current || 1), total: batchTotalDisplay })}
        </span>
      {/if}

      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        {#if queueCount > 1}
          <div class="flex items-center rounded-md border border-neutral-700 overflow-hidden">
            <button
              type="button"
              onclick={() => canvas.selectPrevInpaintResult()}
              class="px-1.5 py-0.5 text-[11px] text-neutral-300 hover:bg-neutral-800 hover:text-neutral-100 transition-colors"
              title={locale.t("canvas.result.prev")}
              aria-label={locale.t("canvas.result.prev")}
            >
              ←
            </button>
            <button
              type="button"
              onclick={() => canvas.selectNextInpaintResult()}
              class="px-1.5 py-0.5 text-[11px] text-neutral-300 border-l border-neutral-700 hover:bg-neutral-800 hover:text-neutral-100 transition-colors"
              title={locale.t("canvas.result.next")}
              aria-label={locale.t("canvas.result.next")}
            >
              →
            </button>
          </div>
        {/if}

        {#if active}
          <button
            type="button"
            onclick={() => canvas.toggleCompareOriginal()}
            class="text-[11px] px-2 py-0.5 rounded-md border transition-colors {canvas.compareOriginal
              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
              : 'border-neutral-700 text-neutral-300 hover:border-neutral-500'}"
            title={locale.t("canvas.result.compare_tip")}
          >
            {locale.t("canvas.result.compare")}
          </button>

          {#if active.patchPreviewUrl}
            <div class="flex items-center rounded-md border border-neutral-700 overflow-hidden text-[10px]">
              <button
                type="button"
                onclick={() => (canvas.previewMode = "full")}
                class="px-1.5 py-0.5 transition-colors {canvas.previewMode === 'full'
                  ? 'bg-neutral-700 text-neutral-100 font-medium'
                  : 'text-neutral-400 hover:text-neutral-200'}"
              >
                {locale.t("canvas.result.preview_full")}
              </button>
              <button
                type="button"
                onclick={() => (canvas.previewMode = "patch")}
                class="px-1.5 py-0.5 border-l border-neutral-700 transition-colors {canvas.previewMode === 'patch'
                  ? 'bg-neutral-700 text-neutral-100 font-medium'
                  : 'text-neutral-400 hover:text-neutral-200'}"
              >
                {locale.t("canvas.result.preview_patch")}
              </button>
            </div>
          {/if}

          <label class="hidden sm:flex items-center gap-1.5 text-[10px] text-neutral-400 pl-1">
            <span>{locale.t("canvas.result.opacity")}</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              bind:value={canvas.previewOpacity}
              class="w-16 accent-indigo-500"
            />
            <span class="w-7 text-right font-mono tabular-nums text-neutral-300">
              {Math.round(canvas.previewOpacity * 100)}%
            </span>
          </label>
        {/if}
      </div>
    </div>

    {#if !collapsed}
      <!-- Filmstrip for multiple candidates or active batch -->
      {#if queueCount > 1 || (batch.active && queueCount > 0)}
        <div class="flex gap-2 overflow-x-auto pb-0.5">
          {#each canvas.resultQueue as item, idx (item.id)}
            {@const isSelected = active?.id === item.id}
            <div
              class="group relative shrink-0 rounded-lg border overflow-hidden transition-colors {isSelected
                ? 'border-indigo-400 ring-1 ring-indigo-400/50 bg-indigo-950/30'
                : 'border-neutral-700 bg-neutral-900 hover:border-neutral-500'}"
            >
              <button
                type="button"
                onclick={() => canvas.selectInpaintResult(item.id)}
                class="block w-16 h-16 relative"
                title={item.seed ? `#${idx + 1} · ${item.seed} · ${item.label}` : `#${idx + 1} · ${item.label}`}
              >
                <img
                  src={item.fullPreviewUrl}
                  alt={item.label}
                  class="w-full h-full object-cover"
                />
                <span class="absolute top-0.5 left-0.5 px-1 rounded bg-black/75 text-[9px] font-mono tabular-nums text-neutral-100">
                  #{idx + 1}
                </span>
                {#if item.seed}
                  <span class="absolute bottom-0 inset-x-0 truncate bg-black/70 px-1 text-[8px] font-mono text-neutral-300">
                    {item.seed}
                  </span>
                {/if}
              </button>
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  canvas.discardInpaintResult(item.id);
                }}
                class="absolute top-0.5 right-0.5 w-4 h-4 rounded bg-black/80 hover:bg-red-700 text-[10px] leading-none text-neutral-300 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                title={locale.t("canvas.result.clear")}
                aria-label={locale.t("canvas.result.clear")}
              >
                ×
              </button>
            </div>
          {/each}
        </div>
      {/if}

      <!-- Decision action row for active candidate -->
      {#if active}
        <div class="flex flex-wrap items-center gap-1.5">
          {#if active.patchPreviewUrl}
            <button
              type="button"
              onclick={() => canvas.acceptInpaintResult("patch", active.id)}
              class="text-[11px] font-medium px-2.5 py-1 rounded-md border border-emerald-500/80 bg-emerald-600/25 text-emerald-100 hover:bg-emerald-600/40 hover:border-emerald-400 transition-colors"
              title={locale.t("canvas.result.accept_patch_tip")}
            >
              {locale.t("canvas.result.accept_patch")}
            </button>
          {/if}

          <button
            type="button"
            onclick={() => canvas.acceptInpaintResult("raster", active.id)}
            class="text-[11px] font-medium px-2.5 py-1 rounded-md border border-indigo-500/80 bg-indigo-600/25 text-indigo-100 hover:bg-indigo-600/40 hover:border-indigo-400 transition-colors"
            title={locale.t("canvas.result.accept_raster_tip")}
          >
            {locale.t("canvas.result.accept_raster")}
          </button>

          <button
            type="button"
            onclick={() => canvas.acceptInpaintResult("replace_base", active.id)}
            class="text-[11px] font-medium px-2.5 py-1 rounded-md border border-amber-500/70 bg-amber-600/20 text-amber-100 hover:bg-amber-600/35 hover:border-amber-400 transition-colors"
            title={locale.t("canvas.result.replace_base_tip")}
          >
            {locale.t("canvas.result.replace_base")}
          </button>

          <button
            type="button"
            onclick={() => canvas.deferInpaintResult()}
            class="text-[11px] px-2.5 py-1 rounded-md border border-neutral-700 text-neutral-200 hover:border-neutral-500 hover:bg-neutral-800 transition-colors"
            title={locale.t("canvas.result.defer_tip")}
          >
            {queueCount > 1 ? locale.t("canvas.result.keep_next") : locale.t("canvas.result.defer")}
          </button>

          <button
            type="button"
            onclick={() => canvas.discardInpaintResult(active.id)}
            class="text-[11px] px-2.5 py-1 rounded-md border border-neutral-700 text-neutral-300 hover:border-red-500/80 hover:text-red-300 hover:bg-red-950/30 transition-colors"
            title={locale.t("canvas.result.clear_tip")}
          >
            {locale.t("canvas.result.clear")}
          </button>

          {#if queueCount > 1}
            <button
              type="button"
              onclick={() => canvas.discardAllInpaintResults()}
              class="ml-auto text-[11px] px-2 py-1 rounded-md text-neutral-400 hover:text-red-300 transition-colors"
              title={locale.t("canvas.result.discard_all_tip")}
            >
              {locale.t("canvas.result.clear_all_deferred")}
            </button>
          {/if}
        </div>
      {:else if queueCount > 0}
        <div class="flex items-center justify-between text-[11px] text-neutral-400">
          <span>{locale.t("canvas.result.select_to_review", { count: String(queueCount) })}</span>
          <button
            type="button"
            onclick={() => canvas.selectInpaintResult(canvas.resultQueue[0].id)}
            class="px-2 py-0.5 rounded-md border border-indigo-500/60 text-indigo-200 hover:bg-indigo-500/20 transition-colors"
          >
            {locale.t("canvas.result.review_first")}
          </button>
        </div>
      {:else if batch.active}
        <p class="text-[11px] text-neutral-400">{locale.t("canvas.waiting_preview")}</p>
      {/if}
    {/if}
  </div>
{/if}
