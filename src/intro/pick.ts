// The channel list under the example duel on /play/. The 3D duel bundle loads after the picker settles, so the
// channel list gets the bandwidth first; it still starts when the picker's API fails.
import { pickChannel } from "../dashboard/picker.ts";
async function start() {
  try {
    await pickChannel();
  } catch {
    // a picker error leaves the example duel working
  } finally {
    import("./main.ts").catch(() => {});
  }
}
void start();
