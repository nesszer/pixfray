// The bubble a fighter wears, kept apart from overlay-stage.ts (which reads `document` as it loads) so a test can
// drive it. overlay-sync.ts takes bubbles down when a moderation event deletes one, and when the chat messages
// or win taunts switch turns off.

/** The fields of a fighter that a showing bubble fills in. */
export type Bubbled = { text?: string | undefined; bubbleUntil: number; messageId?: string | undefined };

/** Take a bubble down now, instead of after its few seconds on screen. */
export function clearBubble(p: Bubbled) {
  p.text = "";
  p.bubbleUntil = 0;
}

/**
 * Take down every bubble already showing whose switch is off, so the switch bites on this snapshot. A chat message
 * carries its message id; a win taunt has none.
 */
export function hideBubbles(shown: { chat: boolean; taunts: boolean }, each: Iterable<Bubbled>) {
  for (const p of each) if (!(p.messageId ? shown.chat : shown.taunts)) clearBubble(p);
}
