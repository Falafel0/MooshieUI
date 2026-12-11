/**
 * Prompt IDs whose canvas preview / stitching is handled directly by the
 * canvas inpaint runner (Neo-Forge crop-resize-stitch and multi-mask/region
 * inpaint chains), preventing raw/cropped ComfyUI outputs from overwriting the
 * stitched canvas preview via App.svelte's finalizeOutputImages().
 */
const canvasManagedPromptIds = new Set<string>();

export function markCanvasManagedPrompt(promptId: string): void {
  const id = promptId.trim();
  if (id) canvasManagedPromptIds.add(id);
}

export function unmarkCanvasManagedPrompt(promptId: string): void {
  canvasManagedPromptIds.delete(promptId.trim());
}

export function isCanvasManagedPrompt(promptId: string): boolean {
  return canvasManagedPromptIds.has(promptId.trim());
}

export function clearCanvasManagedPrompts(): void {
  canvasManagedPromptIds.clear();
}
