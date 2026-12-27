import Konva from "konva";

interface HistoryEntry {
  layerId: string;
  nodes: Konva.Node[];
}

const MAX_HISTORY = 64;

function destroyBatch(batch: HistoryEntry[]) {
  for (const entry of batch) {
    for (const node of entry.nodes) {
      node.destroy();
    }
  }
}

class CanvasHistoryStore {
  // Reactive counters keep `canUndo` / `canRedo` reactive without Svelte 5
  // deeply proxying Konva node graphs inside the stacks.
  private undoCount = $state(0);
  private redoCount = $state(0);
  private _undoStack: HistoryEntry[][] = [];
  private _redoStack: HistoryEntry[][] = [];

  private _konvaLayers: Map<string, Konva.Layer> | null = null;
  private _onRestored: ((layerIds: string[]) => void) | null = null;

  setRefs(konvaLayers: Map<string, Konva.Layer>, _canvasWidth: number, _canvasHeight: number) {
    this._konvaLayers = konvaLayers;
  }

  // Called after undo/redo finishes restoring layers, so the consumer can
  // regenerate anything derived from layer pixels (e.g. thumbnails, crop box).
  setOnRestored(cb: ((layerIds: string[]) => void) | null) {
    this._onRestored = cb;
  }

  get canUndo(): boolean {
    return this.undoCount > 0;
  }

  get canRedo(): boolean {
    return this.redoCount > 0;
  }

  private _captureLayers(layerIds: string[]): HistoryEntry[] {
    if (!this._konvaLayers) return [];
    const entries: HistoryEntry[] = [];
    for (const id of layerIds) {
      const kLayer = this._konvaLayers.get(id);
      if (!kLayer) continue;
      const nodes = kLayer.getChildren().map((node) => node.clone());
      entries.push({ layerId: id, nodes });
    }
    return entries;
  }

  // Snapshot specific layers before a destructive/drawing operation (O(nodes), instant).
  snapshotLayers(layerIds: string[]) {
    const entries = this._captureLayers(layerIds);
    if (entries.length === 0) return;

    this._undoStack.push(entries);
    while (this._undoStack.length > MAX_HISTORY) {
      const evicted = this._undoStack.shift();
      if (evicted) destroyBatch(evicted);
    }

    for (const batch of this._redoStack) {
      destroyBatch(batch);
    }
    this._redoStack = [];
    this.undoCount = this._undoStack.length;
    this.redoCount = 0;
  }

  // Snapshot a single layer (convenience).
  snapshot(layerId: string) {
    this.snapshotLayers([layerId]);
  }

  async undo() {
    if (!this._undoStack.length || !this._konvaLayers) return;
    const entries = this._undoStack.pop()!;

    const redoEntries = this._captureLayers(entries.map((e) => e.layerId));
    this._redoStack.push(redoEntries);
    while (this._redoStack.length > MAX_HISTORY) {
      const evicted = this._redoStack.shift();
      if (evicted) destroyBatch(evicted);
    }

    this.undoCount = this._undoStack.length;
    this.redoCount = this._redoStack.length;

    this._restoreEntries(entries);
  }

  async redo() {
    if (!this._redoStack.length || !this._konvaLayers) return;
    const entries = this._redoStack.pop()!;

    const undoEntries = this._captureLayers(entries.map((e) => e.layerId));
    this._undoStack.push(undoEntries);
    while (this._undoStack.length > MAX_HISTORY) {
      const evicted = this._undoStack.shift();
      if (evicted) destroyBatch(evicted);
    }

    this.undoCount = this._undoStack.length;
    this.redoCount = this._redoStack.length;

    this._restoreEntries(entries);
  }

  private _restoreEntries(entries: HistoryEntry[]) {
    if (!this._konvaLayers) return;

    for (const entry of entries) {
      const kLayer = this._konvaLayers.get(entry.layerId);
      if (!kLayer) continue;

      kLayer.destroyChildren();
      for (const node of entry.nodes) {
        kLayer.add(node.clone());
      }
      kLayer.batchDraw();
    }

    // Destroy the consumed snapshot nodes after cloning them onto the layer.
    destroyBatch(entries);
    this._onRestored?.(entries.map((e) => e.layerId));
  }

  clear() {
    for (const batch of this._undoStack) {
      destroyBatch(batch);
    }
    for (const batch of this._redoStack) {
      destroyBatch(batch);
    }
    this._undoStack = [];
    this._redoStack = [];
    this.undoCount = 0;
    this.redoCount = 0;
  }
}

export const canvasHistory = new CanvasHistoryStore();
