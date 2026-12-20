// The bubble a fighter wears, kept apart from overlay-stage.ts (which reads `document` as it loads) so a test can
// drive it. overlay-sync.ts takes bubbles down when a moderation event deletes one, and when the chat bubbles
// switch turns off.

/** The fields of a fighter that a showing bubble fills in. */
export type Bubbled = { text?: string | undefined; bubbleUntil: number };

/** Take a bubble down now, instead of after its few seconds on screen. */
export function clearBubble(p: Bubbled) {
  p.text = "";
  p.bubbleUntil = 0;
}

/** Bubbles off for the channel: take down every one already showing, so the switch bites on this snapshot. */
export function hideBubbles(bubblesOn: boolean, each: Iterable<Bubbled>) {
  if (bubblesOn) return;
  for (const p of each) clearBubble(p);
}
