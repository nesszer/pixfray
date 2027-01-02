// The channel list under the example duel on /play/. The 3D duel bundle loads once the picker settles or after a
// short timeout, so the channel list gets the bandwidth first; a failed or hanging picker API still starts the duel,
// and the picker keeps running so its rows and search appear when the request later answers.
import { pickChannel } from "../dashboard/picker.ts";

const PICKER_WAIT_MS = 1500;

async function start() {
  const picker = pickChannel().catch(() => {
    // a picker error leaves the example duel working
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      picker,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PICKER_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    import("./main.ts").catch(() => {});
  }
}
void start();
