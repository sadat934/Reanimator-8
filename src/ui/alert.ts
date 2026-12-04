// Decides when the alert area offers a shortcut to the gallery. Pure, no DOM.
// The daily-cap messages (server/generate.ts) and the "ghost is resting" message (src/llm/provider.ts)
// both tell the visitor to use the gallery, so the shortcut follows the text and stays in sync.

export function pointsToGallery(message: string | null): boolean {
  return message !== null && /gallery/i.test(message);
}
