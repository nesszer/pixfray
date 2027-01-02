// The key the per-client socket cap counts by: an IPv4 address as it is, an IPv6 address as its /64. One home or
// server usually holds a whole /64, so counting each IPv6 address apart would let one network take every slot.
// An IPv4-mapped address (::ffff:a.b.c.d) counts as its IPv4; anything that doesn't parse is kept as sent.
export function clientNetwork(ip: string): string {
  const raw = ip.trim().toLowerCase().slice(0, 64);
  if (!raw.includes(":")) return raw;
  let addr = raw.replace(/%.*$/, ""); // a zone id (fe80::1%eth0) names an interface, not a network
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    const b = v4.slice(1).map(Number);
    if (b.some((n) => n > 255)) return raw;
    // the match has four groups, so b holds four numbers
    addr = addr.slice(0, v4.index) + ((b[0]! << 8) | b[1]!).toString(16) + ":" + ((b[2]! << 8) | b[3]!).toString(16);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return raw;
  const groups = (s: string | undefined) => (s ? s.split(":") : []);
  const head = groups(halves[0]),
    tail = groups(halves[1]),
    gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return raw;
  const all = [...head, ...Array<string>(halves.length === 2 ? gap : 0).fill("0"), ...tail];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return raw;
  const n = all.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff)
    // eight groups passed the check above
    return [n[6]! >> 8, n[6]! & 255, n[7]! >> 8, n[7]! & 255].join(".");
  return (
    n
      .slice(0, 4)
      .map((x) => x.toString(16))
      .join(":") + "::/64"
  );
}
