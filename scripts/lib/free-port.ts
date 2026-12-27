// scripts/lib/free-port.ts: a port the OS hands out right now, for a local server a test or script starts next.
import net from "node:net";

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      // A TCP probe listens on a port, so address() is AddressInfo (its type also allows a pipe string).
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}
