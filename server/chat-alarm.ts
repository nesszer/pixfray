// Hourly chat-subscription reconciliation for a room's alarm: checks the platform, repairs a dropped Kick
// subscription, and advances the room's chat state. Kept out of channel.ts so that file stays under its size cap.
import { reconcileChannelSubscription } from "./chat-adapter.ts";
import type { Env } from "./env.ts";
import type { GameEvent, GameState, ReduceOutput } from "./model.ts";

type AlarmRoom = {
  env: Env;
  readState(channel: string): GameState;
  advance(channel: string, event: GameEvent, now: number): ReduceOutput;
  broadcast(state: GameState): void;
};

export async function checkAlarmChat(room: AlarmRoom, channel: string, state: GameState): Promise<void> {
  const checked = await reconcileChannelSubscription(room.env, channel, state.chat.subscriptionId);
  const status = checked?.status ?? null;
  const subscriptionId = state.chat.subscriptionId;
  const renewed = checked?.subscriptionId && checked.subscriptionId !== subscriptionId ? checked : null;
  if (renewed) {
    const now = Date.now();
    let result = room.advance(
      channel,
      {
        type: "chat_subscription",
        subscriptionId: renewed.subscriptionId,
        status: "enabled",
        createdAt: renewed.createdAt || now,
      },
      now,
    );
    result = room.advance(channel, { type: "chat_checked" }, now);
    if (result.visible) room.broadcast(result.state);
    return;
  }
  if (room.readState(channel).chat.subscriptionId !== subscriptionId) return;
  const event: GameEvent =
    status === "enabled" && !state.chat.connected
      ? { type: "chat_verified", subscriptionId }
      : !status || status === "enabled" || status === "webhook_callback_verification_pending"
        ? { type: "chat_checked" }
        : { type: "chat_disconnected", reason: status === "missing" ? "subscription_missing" : status };
  let result = room.advance(channel, event, Date.now());
  let visible = result.visible;
  if (event.type === "chat_verified") {
    result = room.advance(channel, { type: "chat_checked" }, Date.now());
    visible ||= result.visible;
  }
  if (visible) room.broadcast(result.state);
}
