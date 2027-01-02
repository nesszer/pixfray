// The cast of the home page's five scenes, and the order its fighters are built in after the first drawing.
// Pure so the build order and each scene's needs can be tested without a browser.
export type CastUnit = { key: string; scenes: number[]; after?: string };

/** Every fighter body not built before the first frame, in build order: attack poses, guests, crowd, raiders. */
export function castUnits(hosts: string[], guests: string[], crowd: string[], raids: string[]): CastUnit[] {
  return [
    // the hosts' attack poses serve the later duel scenes; scene 0 falls back to their standing pose until ready
    ...hosts.map((id) => ({ key: "attack:" + id, scenes: [2, 3, 4] })),
    ...guests.flatMap((id) => [
      { key: "guest:" + id, scenes: [1] },
      // the attack is added to the guest's body, so it cannot be built before the guest
      { key: "attack:" + id, scenes: [1], after: "guest:" + id },
    ]),
    ...crowd.map((id) => ({ key: "crowd:" + id, scenes: [1, 2, 3, 4] })),
    ...raids.map((id) => ({ key: "raid:" + id, scenes: [3] })),
  ];
}

/** The next unit to build: one a scene near the scroll needs first, else the first left; only units whose pictures are ready. */
export function nextCastUnit(
  units: CastUnit[],
  done: ReadonlySet<string>,
  near: number,
  ready: (unit: CastUnit) => boolean = () => true,
): CastUnit | undefined {
  const want = Math.min(4, Math.max(0, Math.round(near)));
  const can = (u: CastUnit) => !done.has(u.key) && (!u.after || done.has(u.after)) && ready(u);
  return units.find((u) => can(u) && u.scenes.includes(want)) ?? units.find(can);
}

/** Keys still to build before a scene can be drawn without missing fighters. */
export function missingCast(units: CastUnit[], done: ReadonlySet<string>, scene: number): string[] {
  return units.filter((u) => u.scenes.includes(scene) && !done.has(u.key)).map((u) => u.key);
}
