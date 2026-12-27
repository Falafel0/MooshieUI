<script lang="ts">
  import { canvas, type CanvasLayerType } from "../../../stores/canvas.svelte.js";
  import { locale } from "../../../stores/locale.svelte.js";
  import LayerItem from "./LayerItem.svelte";

  let collapsed = $state<Record<CanvasLayerType, boolean>>({
    mask: false,
    region: false,
    controlnet: false,
    raster: false,
  });

  const maskLayers = $derived(canvas.sortedLayers.filter((l) => l.type === "mask"));
  const regionLayers = $derived(canvas.sortedLayers.filter((l) => l.type === "region"));
  const controlnetLayers = $derived(canvas.sortedLayers.filter((l) => l.type === "controlnet"));
  const rasterLayers = $derived.by(() => {
    const rasters = canvas.sortedLayers.filter((l) => l.type === "raster");
    const nonBase = rasters.filter((l) => !l.rasterSettings?.isBase);
    const base = rasters.filter((l) => l.rasterSettings?.isBase);
    return [...nonBase, ...base];
  });

  const activeType = $derived(canvas.activeLayer?.type ?? null);

  const activeMaskCount = $derived(
    canvas.layers.filter((l) => l.type === "mask" && l.visible && (l.maskSettings?.enabled ?? true)).length,
  );
  const activeRegionCount = $derived(
    canvas.layers.filter(
      (l) =>
        l.type === "region" &&
        l.visible &&
        (l.regionSettings?.enabled ?? true) &&
        (l.regionSettings?.prompt?.trim().length ?? 0) > 0,
    ).length,
  );

  const groups = $derived([
    {
      key: "mask" as CanvasLayerType,
      titleKey: "canvas.mask_layers",
      addKey: "canvas.add_mask",
      accentClass: "text-rose-300",
      layers: maskLayers,
    },
    {
      key: "region" as CanvasLayerType,
      titleKey: "canvas.region_layers",
      addKey: "canvas.add_region",
      accentClass: "text-amber-300",
      layers: regionLayers,
    },
    {
      key: "controlnet" as CanvasLayerType,
      titleKey: "canvas.controlnet_layers",
      addKey: "canvas.add_controlnet",
      accentClass: "text-cyan-300",
      layers: controlnetLayers,
    },
    {
      key: "raster" as CanvasLayerType,
      titleKey: "canvas.raster_layers",
      addKey: "canvas.add_raster",
      accentClass: "text-indigo-300",
      layers: rasterLayers,
    },
  ]);

  function toggleGroup(key: CanvasLayerType) {
    collapsed = { ...collapsed, [key]: !collapsed[key] };
  }

  function addToGroup(key: CanvasLayerType) {
    canvas.addLayer(key);
    collapsed = { ...collapsed, [key]: false };
  }
</script>

<div class="space-y-2.5">
  {#each groups as group (group.key)}
    <div class="rounded-lg border border-neutral-800/80 bg-neutral-950/35 px-2 py-1.5">
      <!-- Group header -->
      <div class="flex items-center gap-1">
        <button
          onclick={() => toggleGroup(group.key)}
          class="flex-1 flex items-center gap-1.5 py-0.5 text-left"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="w-3 h-3 shrink-0 text-neutral-500 transition-transform {collapsed[group.key] ? '' : 'rotate-90'}"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
          <span class="text-xs font-medium {activeType === group.key ? group.accentClass : 'text-neutral-300'}">
            {locale.t(group.titleKey)}
          </span>
          <span class="px-1.5 py-0.2 rounded-full bg-neutral-800/90 border border-neutral-700/60 text-[10px] text-neutral-400 tabular-nums">
            {group.layers.length}
          </span>
        </button>
        <button
          onclick={() => addToGroup(group.key)}
          class="w-5 h-5 flex items-center justify-center rounded-md text-neutral-500 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
          title={locale.t(group.addKey)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>

      <!-- Group body -->
      {#if !collapsed[group.key]}
        <div class="space-y-1 mt-1.5">
          {#if group.layers.length === 0}
            <p class="px-2 py-1 text-[10px] text-neutral-600 italic">{locale.t('canvas.no_layers')}</p>
          {:else}
            {#each group.layers as layer (layer.id)}
              <LayerItem {layer} />
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  {/each}

  <div class="pt-1.5 border-t border-neutral-800/80 flex items-center justify-between text-[10px] text-neutral-500">
    <span>{locale.t("canvas.chain_summary_label")}</span>
    <span class="tabular-nums text-neutral-400">
      {locale.t("canvas.chain_summary_counts", {
        masks: String(activeMaskCount),
        regions: String(activeRegionCount),
      })}
    </span>
  </div>
</div>
