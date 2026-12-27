import { progress } from "../stores/progress.svelte.js";
import { readTempImageBytes, recoverPromptOutputs } from "./api.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface WaitForPromptOptions {
  shouldCancel?: () => boolean;
}

/** Poll until a prompt is no longer in the progress queue (with early cancel/error exit). */
export async function waitForPromptCompletion(
  promptId: string,
  timeoutMs = 600_000,
  opts?: WaitForPromptOptions,
): Promise<void> {
  const start = Date.now();
  while (progress.pendingPrompts.some((p) => p.promptId === promptId)) {
    if (opts?.shouldCancel?.()) {
      throw new Error("Generation cancelled");
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Generation timed out (${promptId})`);
    }
    await sleep(150);
  }
}

async function tryRecoverPromptOutput(promptId: string): Promise<string | null> {
  try {
    const { images } = await recoverPromptOutputs(promptId);
    const filename = images.at(-1)?.temp_filename?.trim();
    if (!filename) return null;
    progress.registerPromptOutput(promptId, filename);
    return filename;
  } catch {
    return null;
  }
}

/**
 * Wait for a prompt to finish and return its output temp filename.
 * Detects cancellation and generation errors immediately, avoids hammering
 * `recoverPromptOutputs` while actively running, and exits cleanly after a
 * short grace window once the prompt leaves the pending queue.
 */
export async function waitForPromptOutput(
  promptId: string,
  timeoutMs = 600_000,
  opts?: WaitForPromptOptions,
): Promise<string> {
  const existing = progress.getPromptOutputTemp(promptId);
  if (existing) return existing;

  const initialError = progress.lastError;
  const start = Date.now();
  let lastRecoverAttempt = 0;
  let postCompleteAttempts = 0;
  const MAX_POST_COMPLETE_ATTEMPTS = 6;

  while (Date.now() - start < timeoutMs) {
    if (opts?.shouldCancel?.()) {
      throw new Error("Generation cancelled");
    }

    const registered = progress.getPromptOutputTemp(promptId);
    if (registered) return registered;

    const currentError = progress.lastError;
    if (
      currentError &&
      (!initialError || currentError.timestamp !== initialError.timestamp)
    ) {
      throw new Error(currentError.message || "Generation failed");
    }

    const pending = progress.pendingPrompts.some((p) => p.promptId === promptId);
    const now = Date.now();

    if (!pending) {
      postCompleteAttempts++;
      const recovered = await tryRecoverPromptOutput(promptId);
      if (recovered) return recovered;
      if (postCompleteAttempts >= MAX_POST_COMPLETE_ATTEMPTS) {
        const finalReg = progress.getPromptOutputTemp(promptId);
        if (finalReg) return finalReg;
        throw new Error(`No output image found for prompt ${promptId}`);
      }
      await sleep(400);
      continue;
    }

    if (now - lastRecoverAttempt >= 2500) {
      lastRecoverAttempt = now;
      const recovered = await tryRecoverPromptOutput(promptId);
      if (recovered) return recovered;
    }

    await sleep(200);
  }

  throw new Error(`No output image found for prompt ${promptId}`);
}

/** Load a temp output as PNG bytes (via fast binary IPC in desktop mode). */
export async function tempOutputToUploadBytes(tempFilename: string): Promise<Uint8Array> {
  const bytes = await readTempImageBytes(tempFilename);
  const lower = tempFilename.toLowerCase();
  const type = lower.endsWith(".webp")
    ? "image/webp"
    : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
      ? "image/jpeg"
      : "image/png";
  if (type === "image/png") {
    return bytes;
  }
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type });
  const canvas = document.createElement("canvas");
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode temp output"));
      el.src = url;
    });
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2d unavailable");
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/png");
    });
    if (!pngBlob) throw new Error("PNG encode failed");
    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}
