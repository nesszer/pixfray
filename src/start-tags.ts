// Name tags and floating numbers over the fighters: keeps each inside the stage and clear of the card.
import * as THREE from "three";
import { avoidPanel, type PanelBox } from "./start-onboarding-3d.ts";
import { easeOut, range } from "./start-props.ts";
import { h } from "./dom.ts";

const HEADER = 60; // px the page's header takes at the top of the stage

export type LabelLead = {
  root: THREE.Object3D;
  idle: { height: number };
  label: HTMLElement;
  shown: number;
  down: boolean;
  built: number;
};
export type LabelCrowd = { x: number; z: number; f: { group: THREE.Object3D }; label: HTMLElement };
export type LabelFloat = { el: HTMLElement; at: THREE.Vector3; since: number; life: number; rise: number };
export type FloatKind = "hit" | "crit" | "miss" | "say";

/** Writes a new channel name into an existing fighter tag. */
export function setTagText(label: HTMLElement, name: string) {
  label.querySelector("span")!.textContent = name; // makeTag() made it
}

/** A fighter's name tag over the arena. */
export function makeTag(tags: HTMLElement, name: string, lead = false) {
  const el = h("div", { class: lead ? "tag lead" : "tag" }, h("i", {}, h("b")), h("span", {}, name));
  tags.append(el);
  return el;
}

/** A floating hit, miss, number or chat line over the arena. */
export function makeFloat(
  tags: HTMLElement,
  floats: LabelFloat[],
  now: number,
  text: string,
  x: number,
  y: number,
  z: number,
  kind: FloatKind,
) {
  const el = h("div", { class: "float " + kind }, text),
    say = kind === "say";
  tags.append(el);
  floats.push({ el, at: new THREE.Vector3(x, y, z), since: now, life: say ? 1.9 : 1.15, rise: say ? 0.15 : 0.75 });
}

/** Draws every fighter's name tag and every floating number for one frame. */
export function drawLabels(o: {
  camera: THREE.PerspectiveCamera;
  spare: THREE.Vector3;
  W: number;
  H: number;
  copyEnd: () => number;
  copyLeft: () => number;
  panelRect?: (() => PanelBox | null) | undefined;
  beat: number;
  leadUpTo: number;
  crowdAt: number;
  small: boolean;
  now: number;
  beatAt: number;
  everyone: readonly LabelLead[];
  leads: readonly LabelLead[];
  crowd: readonly LabelCrowd[];
  floats: LabelFloat[];
}) {
  const covered = o.copyEnd(), // a label that would touch the copy is left out
    edge = o.copyLeft(),
    panel = o.panelRect?.() ?? null,
    over = new THREE.Vector3();
  function place(el: HTMLElement, at: THREE.Vector3, visible: boolean, opacity = 1) {
    o.spare.copy(at).project(o.camera);
    const rawY = Math.max(HEADER + el.offsetHeight, (0.5 - o.spare.y * 0.5) * o.H),
      // kept inside the stage and under the page's header, so a long name or a high number isn't cut off or on a link
      half = Math.min(el.offsetWidth / 2, o.W / 2),
      rawX = Math.min(o.W - half, Math.max(half, (o.spare.x * 0.5 + 0.5) * o.W)),
      fit = panel ? avoidPanel(rawX, rawY, el.offsetWidth, el.offsetHeight, o.W, HEADER, panel) : null,
      x = fit ? fit.x : rawX,
      y = fit ? fit.y : rawY,
      on =
        visible &&
        (fit ? fit.visible : true) &&
        o.spare.z < 1 &&
        y - el.offsetHeight >= covered &&
        x + half + 8 <= edge;
    el.style.opacity = on ? String(opacity) : "0";
    if (!on) return;
    el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`;
  }
  for (const f of o.everyone) {
    over.copy(f.root.position).y += f.idle.height + 0.28;
    place(f.label, over, o.leads.includes(f) && !f.down && f.built > 0.9 && o.beat <= o.leadUpTo);
    f.label.querySelector("b")!.style.width = f.shown.toFixed(0) + "%"; // tag() made it
  }
  for (const c of o.crowd) {
    over.set(c.x, 1.65 + c.f.group.position.y, c.z);
    place(c.label, over, o.beat === o.crowdAt && !o.small && o.now - o.beatAt > 0.5);
  }
  for (let i = o.floats.length - 1; i >= 0; i--) {
    const f = o.floats[i]!, // in range
      t = (o.now - f.since) / f.life;
    if (t >= 1) {
      f.el.remove();
      o.floats.splice(i, 1);
      continue;
    }
    over.copy(f.at).y += easeOut(t) * f.rise;
    place(f.el, over, true, 1 - range(t, 0.7, 1));
  }
}
