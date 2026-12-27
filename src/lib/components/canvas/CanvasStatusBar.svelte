<script lang="ts">
  import { canvas } from "../../stores/canvas.svelte.js";
  import { locale } from "../../stores/locale.svelte.js";
</script>

<div class="flex items-center justify-between px-3 py-1 bg-neutral-900 border-t border-neutral-800 text-[11px] text-neutral-500">
  <div class="flex items-center gap-4">
    <span class="tabular-nums">{canvas.canvasWidth} &times; {canvas.canvasHeight}</span>
    {#if canvas.cursorPos}
      <span class="tabular-nums">
        x: {Math.round(canvas.cursorPos.x)}, y: {Math.round(canvas.cursorPos.y)}
      </span>
    {/if}
    {#if canvas.resultQueue.length > 0}
      <span class="px-1.5 py-0.2 rounded-full bg-indigo-500/20 border border-indigo-500/40 text-[10px] text-indigo-200 tabular-nums">
        {locale.t("canvas.status.pending_results", { count: String(canvas.resultQueue.length) })}
      </span>
    {/if}
  </div>
  <div class="flex items-center gap-4">
    {#if canvas.activeLayer}
      <span class="text-neutral-400">{canvas.activeLayer.name}</span>
    {/if}
    <span class="tabular-nums">{canvas.zoomPercent}%</span>
  </div>
</div>
