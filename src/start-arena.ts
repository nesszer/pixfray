// The try-out fight on /start: a 2D scene where the channel someone types becomes a fighter and duels an example chatter,
// with an example chat beside it. Everything in it is made up on the page: it never looks the name up or calls Twitch.
// One clock drives the story and the drawing, so pausing, leaving the screen or hiding the tab stops both.
import { planDuel } from "./start-duel.ts";
import { h, $ } from "./ui.ts";

type Cell = { x: number; y: number; w: number; h: number };
type Pose = "idle" | "walk" | "attack" | "ko";
type Entry = { id: string; url: string; animations: Partial<Record<Pose, Cell[]>> };
type Art = { image: HTMLImageElement; poses: Record<Pose, Cell[]>; tall: number; feet: number; middle: number };
type Fighter = {
  name: string;
  id: string;
  x: number;
  to: number;
  y: number; // 0 on the floor, negative in the air
  fall: number;
  depth: number; // 0 at the back of the floor, 1 at the front
  face: 1 | -1;
  pose: "idle" | "attack" | "ko";
  since: number;
  hp: number;
  shownHp: number;
  hitAt: number;
  fast: boolean;
  duel: boolean;
  star: boolean; // the streamer's own fighter
  raider: boolean;
};
type Bit = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  left: number;
  size: number;
  color: string;
  drop: number;
};
type Word = { x: number; y: number; z: number; text: string; size: number; color: string; at: number };

const STREAMER = "crimson-warlord",
  RIVAL = "shuten-oni",
  // light sheets only: the whole cast is about 0.5 MB
  CROWD = [
    "goblin-knight",
    "red-samurai",
    "goblin-mage",
    "twin-blade",
    "space-soldier",
    "blue-samurai",
    "goblin-samurai",
    "red-swordswoman",
    "onmyoji-mage",
  ],
  TALL: Record<string, number> = { "shuten-oni": 128, "goblin-knight": 84, "goblin-mage": 84, "goblin-samurai": 88 };
const NAMES =
  "moss juno pip dax vee otto lumi bo nyx zed fern koko milo suki ash remy tofu wren iggy lark basil echo rin sol".split(
    " ",
  );
const NOBODY = "yourchannel"; // the streamer's fighter until a name is typed
const VIEW = 520, // the scene is drawn 520 units tall and scaled to its box
  FLOOR = 408,
  SPOTS = [-335, -262, -190, 185, 258, 330, 420, -420],
  LAMPS = [-1015, -615, -400, -215, 215, 400, 615, 1015];
const css = getComputedStyle(document.documentElement),
  tokens = new Map<string, string>();
/** A color or font token of public/dashboard.css, read once. */
function token(name: string) {
  const value = tokens.get(name) ?? css.getPropertyValue(name).trim();
  tokens.set(name, value);
  return value;
}
const GOLD = token("--accent"),
  TEXT = token("--text"),
  BG = token("--bg"),
  WIN = token("--positive"),
  LOSS = token("--negative"),
  NAME_COLORS = ["--chart-2", "--chart-3", "--chart-4", "--chart-6"].map((name) => token(name));
const between = (a: number, b: number) => a + Math.random() * (b - a);
function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)]!; // every list passed here is non-empty
}
function colorOf(name: string) {
  let sum = 0;
  for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
  return NAME_COLORS[sum % NAME_COLORS.length]!; // in range: a remainder
}

const art = new Map<string, Art>();
function load(url: string) {
  const image = new Image();
  image.src = url;
  return image.decode().then(() => image);
}
// Sheets leave different empty space around their characters: measure the first idle picture, so all stand on the floor.
function measure(entry: Entry, image: HTMLImageElement): Art | null {
  const { idle, walk, attack, ko } = entry.animations,
    first = idle?.[0];
  if (!idle || !first) return null;
  const canvas = h("canvas", { width: first.w, height: first.h }),
    g = canvas.getContext("2d");
  if (!g) return null;
  g.drawImage(image, first.x, first.y, first.w, first.h, 0, 0, first.w, first.h);
  const { data } = g.getImageData(0, 0, first.w, first.h);
  let top = first.h,
    feet = 0,
    left = first.w,
    right = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! < 40) continue; // in range: i < data.length
    const p = (i - 3) / 4,
      x = p % first.w,
      y = Math.floor(p / first.w);
    top = Math.min(top, y);
    feet = Math.max(feet, y + 1);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  if (feet <= top) return null;
  return {
    image,
    poses: { idle, walk: walk ?? idle, attack: attack ?? idle, ko: ko ?? idle },
    tall: feet - top,
    feet,
    middle: Math.round((left + right) / 2),
  };
}

/** asked: false only shows the channel's fighter with reduced motion, and waits for the Duel button. */
export type Arena = { start: (channel: string, asked?: boolean) => void };

/** Sets the scene up in #try and plays it. calm (reduced motion) fights only when asked, with no zoom, shake or flash. */
export function startArena(calm: boolean, bot: string): Arena {
  const canvas = $<HTMLCanvasElement>("#try-scene"),
    log = $("#try-log"),
    pauseButton = $<HTMLButtonElement>("#try-pause"),
    fightButton = $<HTMLButtonElement>("#try-fight"),
    lootButton = $<HTMLButtonElement>("#try-loot"),
    raidButton = $<HTMLButtonElement>("#try-raid");
  const g = canvas.getContext("2d") as CanvasRenderingContext2D; // a canvas only drawn in 2D always has one
  let fighters: Fighter[] = [],
    bits: Bit[] = [],
    words: Word[] = [],
    waits: { at: number; go: () => void }[] = [],
    channel = NOBODY,
    background: HTMLImageElement | null = null,
    clock = 0, // the story's time, ms
    now = 0, // the drawing's time: the same, but slower during a knockout
    speed = 1,
    shake = 0,
    flash = 0,
    titleAt = 0,
    last = 0,
    raf = 0,
    ready = false, // the two duelists have their pictures
    begin = () => {}, // the fight to show once ready
    paused = false,
    onScreen = true,
    unit = 1,
    density = 1;
  const cam = { x: 0, zoom: 1, toX: 0, toZoom: 1 };
  let nextFight: (() => void) | null = null;

  // A new fight drops these waits, which ends whatever story was still running on them.
  const wait = (ms: number) => new Promise<void>((go) => waits.push({ at: clock + ms, go }));
  const height = (f: Fighter) => (TALL[f.id] ?? 104) * (f.star ? 1.25 : 1) * (0.72 + 0.38 * f.depth);
  const pose = (f: Fighter, next: Fighter["pose"]) => {
    f.pose = next;
    f.since = now;
  };
  const hop = (f: Fighter, force: number) => {
    f.fall = -force;
    f.y = -1;
  };
  function say(name: string, text: string, fromBot = false) {
    const who = h("b", {}, name);
    who.style.color = fromBot ? GOLD : colorOf(name);
    log.append(h("p", fromBot ? { class: "bot" } : {}, who, " " + text));
    while (log.childElementCount > 14) log.firstElementChild?.remove();
  }
  function add(name: string, id: string, x: number, depth: number, more: Partial<Fighter> = {}) {
    const f: Fighter = {
      name,
      id,
      x,
      to: x,
      y: 0,
      fall: 0,
      depth,
      face: x < 0 ? 1 : -1,
      pose: "idle",
      since: now - between(0, 900),
      hp: 100,
      shownHp: 100,
      hitAt: -1000,
      fast: false,
      duel: false,
      star: false,
      raider: false,
      ...more,
    };
    fighters.push(f);
    return f;
  }
  const word = (f: Fighter, text: string, color: string, size: number) =>
    words.push({ x: f.x, y: -height(f) * 0.72, z: f.depth, text, color, size, at: now });
  function dust(f: Fighter, count: number) {
    for (let i = 0; i < count; i++)
      bits.push({
        x: f.x,
        y: between(-6, 0),
        z: f.depth,
        vx: between(-190, 190),
        vy: between(-170, -20),
        left: between(0.3, 0.8),
        size: between(3, 7),
        color: token("--text-3"),
        drop: 300,
      });
  }
  function sparks(x: number, y: number, z: number) {
    for (let i = 0; i < 30; i++) {
      const angle = between(0, Math.PI * 2),
        force = between(90, 430);
      bits.push({
        x,
        y,
        z,
        vx: Math.cos(angle) * force,
        vy: Math.sin(angle) * force,
        left: between(0.15, 0.5),
        size: between(2, 6),
        color: pick([TEXT, GOLD, token("--warning")]),
        drop: 160,
      });
    }
  }

  function gather(name: string) {
    waits = [];
    nextFight = null;
    bits = [];
    words = [];
    speed = 1;
    Object.assign(cam, { x: 0, zoom: 1, toX: 0, toZoom: 1 });
    channel = name;
    titleAt = now;
    log.replaceChildren();
    fightButton.disabled = true;
    lootButton.disabled = raidButton.disabled = false;
    fighters = [];
    SPOTS.forEach((x, i) =>
      // in range: a remainder
      add(pick(NAMES.slice(i * 3, i * 3 + 3)), CROWD[i % CROWD.length]!, x, 0.05 + (i % 3) * 0.12),
    );
    return add(name, STREAMER, -110, 0.85, { star: true, face: 1 });
  }
  async function story(star: Fighter) {
    if (!calm) {
      star.y = -520;
      star.fall = 300;
    }
    say("moss", "wait is that " + channel);
    await wait(850);
    for (const f of fighters) if (f !== star && !calm) hop(f, between(150, 280));
    say("juno", "no way");
    await wait(700);
    const kai = add("kai", RIVAL, 470, 0.85, { face: -1 });
    kai.to = 130;
    say("kai", "!fight @" + channel);
    await wait(900);
    say(bot, `@kai challenges @${channel}! @${channel}, type !accept to fight.`, true);
    await wait(900);
    say(channel, "!accept");
    await duel(star, kai);
    await rounds();
  }
  // After the first duel: another one by itself every few seconds, or at once on the Duel button.
  async function rounds() {
    for (;;) {
      fightButton.disabled = false;
      await new Promise<void>((go) => {
        nextFight = go;
        if (!calm) waits.push({ at: clock + 2600, go });
      });
      nextFight = null;
      fightButton.disabled = true;
      // picked after the wait, since a raid replaces the last one's fighters; the streamer and kai are always here
      const near = fighters.filter((f) => art.has(f.id) && Math.abs(f.x) < 340),
        a = pick(near),
        b = pick(near.filter((f) => f.id !== a.id)),
        home = [a, b].map((f) => ({ f, x: f.x, depth: f.depth }));
      a.duel = b.duel = true; // a raid leaves them in from here
      say(a.name, "!fight @" + b.name);
      await wait(600);
      say(b.name, "!accept");
      await duel(a, b);
      for (const { f, x, depth } of home)
        if (!f.star) {
          f.to = x;
          f.depth = depth;
        }
    }
  }
  async function duel(a: Fighter, b: Fighter) {
    for (const f of fighters) if (f !== a && f !== b && f.depth > 0.5) f.depth = 0.35;
    for (const f of [a, b]) Object.assign(f, { duel: true, fast: true, hp: 100, shownHp: 100, depth: 0.85 });
    a.to = -78;
    b.to = 78;
    if (!calm) cam.toZoom = 1.42;
    await wait(1000);
    a.face = 1;
    b.face = -1;
    a.fast = b.fast = false;
    let winner = a,
      loser = b;
    for (const blow of planDuel()) {
      const [by, foe] = blow.by === 0 ? [a, b] : [b, a],
        end = blow.left === 0;
      pose(by, "attack");
      by.to = foe.x - by.face * 62;
      by.fast = true;
      if (end && !calm) {
        speed = 0.35;
        cam.toZoom = 1.85;
        cam.toX = foe.x;
      }
      await wait(end && !calm ? 620 : 260);
      if (blow.damage) {
        foe.hp = blow.left;
        foe.hitAt = now;
        foe.x += by.face * (blow.crit ? 24 : 12);
        sparks(foe.x - by.face * 14, -height(foe) * 0.52, 0.85);
        if (!calm) {
          shake = end ? 20 : blow.crit ? 12 : 6;
          flash = end ? 0.5 : 0;
        }
        word(foe, (blow.crit ? "CRIT -" : "-") + blow.damage, blow.crit ? GOLD : TEXT, blow.crit ? 36 : 28);
      } else word(foe, "MISS", TEXT, 26);
      if (end) {
        pose(foe, "ko");
        hop(foe, 260);
        foe.to = foe.x + by.face * 90;
        [winner, loser] = [by, foe];
        await wait(900);
        speed = 1;
      }
      by.to = by === a ? -78 : 78;
      await wait(320);
      if (!end) foe.to = foe === a ? -78 : 78;
      by.fast = false;
      if (by.pose === "attack") pose(by, "idle");
      await wait(220);
    }
    cam.toZoom = 1;
    cam.toX = 0;
    say(bot, `${winner.name} beat ${loser.name}!`, true);
    if (!calm) for (const f of fighters) if (f !== loser) hop(f, between(170, 300));
    say(pick(["pip", "dax", "vee"]), pick(["that crit", "me next", "run it back", "gg"]));
    await wait(1700);
    a.duel = b.duel = false;
    a.hp = b.hp = 100;
    pose(loser, "idle");
    a.to = -120;
    b.to = 120;
  }
  async function loot() {
    lootButton.disabled = true;
    say(bot, "A loot drop appeared! Type !loot in the next 60 seconds before it flies away.", true);
    for (let i = 0; i < (calm ? 0 : 70); i++)
      bits.push({
        x: between(-330, 330),
        y: between(-620, -380),
        z: between(0.2, 1),
        vx: 0,
        vy: between(20, 120),
        left: 4,
        size: between(6, 11),
        color: pick([GOLD, token("--accent-hover")]),
        drop: 520,
      });
    for (const dollars of [4, 7, 12]) {
      await wait(600);
      const f = pick(fighters.filter((one) => art.has(one.id)));
      say(f.name, "!loot");
      if (!calm) hop(f, 260);
      word(f, "+$" + dollars, GOLD, 28);
    }
    lootButton.disabled = false;
  }
  async function raid() {
    raidButton.disabled = true;
    fighters = fighters.filter((f) => !f.raider || f.duel);
    const loaded = CROWD.filter((id) => art.has(id)),
      cast = loaded.length ? loaded : [RIVAL],
      half = Math.min(430, canvas.clientWidth / unit / 2 - 30);
    for (let i = 0; i < 40; i++) {
      const name = NAMES[i % NAMES.length]! + (i + 7); // in range: a remainder
      add(name, pick(cast), between(-half, half), between(0, 0.7), {
        raider: true,
        ...(calm ? {} : { y: -between(420, 640), fall: between(0, 200) }),
      });
      if (i % 8 === 0) say(name, pick(["hi", "raid", "we made it", "who wants a duel"]));
      await wait(55);
    }
    raidButton.disabled = false;
  }

  function drawTitle(width: number, zoom: number) {
    if (channel === NOBODY) return; // only a typed name goes up in lights
    const age = Math.min(1, (now - titleAt) / 700),
      ease = calm ? 1 : 1 - (1 - age) ** 4,
      font = (size: number) => `650 ${size}px Fraunces, Georgia, serif`;
    g.save();
    g.textAlign = "center";
    g.font = font(150);
    // the name stays whole while the camera moves: its room is the scene less the camera's shift on both sides
    const size = Math.min(150, (150 * (width - 50 - Math.abs(cam.x))) / (zoom * g.measureText(channel).width));
    g.font = font(size);
    g.translate(-cam.x * 0.4, 175);
    g.scale((2.2 - 1.2 * ease) * zoom, (2.2 - 1.2 * ease) * zoom);
    g.globalAlpha = ease;
    g.fillStyle = BG;
    g.fillText(channel, 4, 5);
    g.fillStyle = GOLD;
    g.fillText(channel, 0, 0);
    g.restore();
  }
  function drawFighter(f: Fighter, dueling: boolean, crowded: boolean) {
    const a = art.get(f.id);
    if (!a) return; // its picture is still loading
    const tall = height(f),
      scale = tall / a.tall,
      floor = FLOOR + f.depth * 62,
      walking = f.pose === "idle" && Math.abs(f.to - f.x) > 4,
      cells = a.poses[walking ? "walk" : f.pose],
      age = (now - f.since) / 1000,
      step =
        f.pose === "attack"
          ? Math.min(cells.length - 1, Math.floor((age / 0.42) * cells.length * speed))
          : f.pose === "ko"
            ? Math.min(cells.length - 1, Math.floor(age * 7))
            : calm && !walking
              ? 0 // reduced motion: no idle breathing
              : Math.floor(Math.max(0, age) * (walking ? 9 : 7)) % cells.length,
      cell = cells[Math.max(0, step)];
    if (!cell) return;
    g.globalAlpha = 0.42 * Math.max(0.2, 1 + f.y / 500);
    g.fillStyle = BG;
    g.beginPath();
    g.ellipse(f.x, floor, tall * 0.36, tall * 0.075, 0, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = dueling && !f.duel ? (Math.abs(f.x) < 150 ? 0.35 : 0.8) : 1;
    g.save();
    g.translate(f.x, floor + f.y);
    g.scale(f.face * scale, scale);
    const draw = () => g.drawImage(a.image, cell.x, cell.y, cell.w, cell.h, -a.middle, -a.feet, cell.w, cell.h);
    draw();
    if (!calm && now - f.hitAt < 110) {
      g.globalCompositeOperation = "lighter"; // a hit lights the fighter up
      draw();
      draw();
    }
    g.restore();
    g.globalAlpha = 1;
    if (!f.duel && ((crowded && f.raider) || (dueling && Math.abs(f.x) < 215))) return; // no room for the name
    // the scene shrinks on phones; names keep the page's smallest sizes
    const size = f.duel || f.star ? Math.max(15, 14 / unit) : Math.max(12, 12 / unit),
      top = floor + f.y - tall - 8,
      name = f.name.length > 16 ? f.name.slice(0, 15) + "…" : f.name;
    g.font = `650 ${size}px ${token("--font-sans")}`;
    g.textAlign = "center";
    const width = g.measureText(name).width;
    g.fillStyle = token("--panel");
    g.fillRect(f.x - width / 2 - 6, top - size - 2, width + 12, size + 4);
    g.fillStyle = f.star ? GOLD : colorOf(f.name);
    g.fillText(name, f.x, top - 3);
    if (!f.duel) return;
    f.shownHp += (f.hp - f.shownHp) * 0.12;
    g.fillStyle = BG;
    g.fillRect(f.x - 42, top - size - 15, 84, 10);
    g.fillStyle = TEXT;
    g.fillRect(f.x - 40, top - size - 13, 0.8 * f.shownHp, 6);
    g.fillStyle = f.hp > 35 ? WIN : LOSS;
    g.fillRect(f.x - 40, top - size - 13, 0.8 * f.hp, 6);
  }
  function drawFloor() {
    const wood = g.createLinearGradient(0, FLOOR - 22, 0, VIEW + 20);
    wood.addColorStop(0, token("--border"));
    wood.addColorStop(0.25, token("--raised"));
    wood.addColorStop(1, BG);
    g.fillStyle = wood;
    g.fillRect(-2000, FLOOR - 22, 4000, 190);
    g.fillStyle = token("--border-strong");
    g.fillRect(-2000, FLOOR - 24, 4000, 3);
    g.fillStyle = BG;
    g.globalAlpha = 0.4;
    for (let r = 0; r < 5; r++) {
      g.fillRect(-2000, FLOOR - 2 + r * r * 7 + r * 12, 4000, 2);
      for (let i = -26; i < 26; i++) g.fillRect(i * 76 + (r % 2) * 38, FLOOR - 22 + r * r * 5 + r * 10, 2, 24 + r * 8);
    }
    g.globalAlpha = 0.5;
    g.globalCompositeOperation = "lighter";
    for (const x of LAMPS) {
      const reach = 150 * (calm ? 1 : 1 + Math.sin(now / 90 + x) * 0.05 + Math.sin(now / 37 + x) * 0.04),
        glow = g.createRadialGradient(x, FLOOR - 86, 2, x, FLOOR - 86, reach);
      glow.addColorStop(0, token("--warning"));
      glow.addColorStop(1, "transparent");
      g.fillStyle = glow;
      g.fillRect(x - 165, FLOOR - 250, 330, 330);
    }
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    for (const x of LAMPS) {
      g.fillStyle = token("--raised");
      g.fillRect(x - 4, FLOOR - 76, 8, 62);
      g.fillStyle = token("--warning");
      g.fillRect(x - 7, FLOOR - 90, 14, 14);
      g.fillStyle = TEXT;
      g.fillRect(x - 4, FLOOR - 88 + (calm ? 0 : Math.sin(now / 70 + x) * 3), 8, 10);
    }
  }
  function move(dt: number) {
    for (const f of fighters) {
      const gap = f.to - f.x,
        step = (f.fast ? 620 : 190) * dt;
      if (f.pose !== "ko" || f.y < 0) f.x += Math.abs(gap) < step ? gap : Math.sign(gap) * step;
      if (!f.duel && f.pose === "idle" && Math.abs(gap) > 4) f.face = gap < 0 ? -1 : 1;
      if (f.y >= 0 && f.fall >= 0) continue;
      const falling = f.fall;
      f.fall += 1150 * dt;
      f.y += f.fall * dt;
      if (f.y < 0) continue;
      f.y = f.fall = 0;
      if (falling < 420) continue;
      dust(f, f.star ? 46 : 7);
      if (f.star && !calm) {
        shake = 22;
        flash = 0.35;
      }
    }
    for (const p of bits) {
      p.left -= dt;
      p.vy += p.drop * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y <= 0) continue;
      p.y = 0;
      p.vy *= -0.42;
      p.vx *= 0.6;
      p.left = Math.min(p.left, 1.4);
    }
    bits = bits.filter((p) => p.left > 0);
    words = words.filter((p) => now - p.at < 950);
  }
  function draw() {
    const width = canvas.width / density / unit,
      jolt = shake > 0.4 ? shake : 0,
      back = 1 + (cam.zoom - 1) * 0.35;
    g.setTransform(density * unit, 0, 0, density * unit, 0, 0);
    g.imageSmoothingEnabled = true;
    g.fillStyle = BG;
    g.fillRect(0, 0, width, VIEW);
    g.translate(width / 2 + between(-jolt, jolt), between(-jolt, jolt));
    if (background) {
      const w = Math.max(width * 1.12, 1050),
        tall = (w * background.naturalHeight) / background.naturalWidth;
      g.save();
      g.translate(-cam.x * 0.25, 220);
      g.scale(back, back);
      g.drawImage(background, -w / 2, -tall * 0.52, w, tall);
      g.restore();
    }
    drawTitle(width, back);
    g.translate(0, FLOOR);
    g.scale(cam.zoom, cam.zoom);
    g.translate(-cam.x, -FLOOR);
    drawFloor();
    g.imageSmoothingEnabled = false;
    const dueling = fighters.some((f) => f.duel),
      crowded = fighters.length > 24;
    fighters.sort((a, b) => a.depth - b.depth || Number(a.pose === "attack") - Number(b.pose === "attack"));
    for (const f of fighters) drawFighter(f, dueling, crowded);
    for (const p of bits) {
      g.globalAlpha = Math.min(1, p.left * 3);
      g.fillStyle = p.color;
      g.fillRect(p.x - p.size / 2, FLOOR + p.z * 62 + p.y - p.size, p.size, p.size);
    }
    for (const p of words) {
      const age = (now - p.at) / 950,
        punch = age < 0.12 && !calm ? 1 + (0.12 - age) * 6 : 1;
      g.save();
      g.translate(p.x, FLOOR + p.z * 62 + p.y - age * 46);
      g.scale(punch, punch);
      g.globalAlpha = Math.min(1, (1 - age) * 3);
      g.font = `650 ${p.size}px ${token("--font-sans")}`;
      g.textAlign = "center";
      g.lineWidth = 6;
      g.lineJoin = "round";
      g.strokeStyle = BG;
      g.strokeText(p.text, 0, 0);
      g.fillStyle = p.color;
      g.fillText(p.text, 0, 0);
      g.restore();
    }
    g.globalAlpha = 1;
    if (flash < 0.02) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = flash;
    g.fillStyle = TEXT;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalAlpha = 1;
  }
  function tick(time: number) {
    raf = requestAnimationFrame(tick);
    const ms = Math.min(40, last ? time - last : 0),
      ease = 1 - 0.93 ** (ms / 16.7), // the same camera speed at 60 and 144 Hz
      fade = 0.87 ** (ms / 16.7);
    last = time;
    clock += ms;
    now += ms * speed;
    const due = waits.filter((w) => w.at <= clock);
    waits = waits.filter((w) => w.at > clock);
    for (const w of due) w.go();
    shake *= fade;
    flash *= fade;
    cam.zoom += (cam.toZoom - cam.zoom) * ease;
    cam.x += (cam.toX - cam.x) * ease;
    move((ms * speed) / 1000);
    draw();
  }
  function run() {
    const go = ready && !paused && onScreen;
    if (go && !raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    } else if (!go && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }
  function setPaused(next: boolean) {
    paused = next;
    pauseButton.textContent = paused ? "Play" : "Pause";
    run();
  }
  // Any of the three buttons also starts a paused scene, so a press always shows something.
  const press = (act: () => unknown) => () => {
    setPaused(false);
    act();
  };
  pauseButton.addEventListener("click", () => setPaused(!paused));
  fightButton.addEventListener(
    "click",
    press(() => nextFight?.()),
  );
  lootButton.addEventListener("click", press(loot));
  raidButton.addEventListener("click", press(raid));

  new ResizeObserver(() => {
    density = Math.min(2, devicePixelRatio || 1);
    unit = canvas.clientHeight / VIEW || 1;
    canvas.width = Math.round(canvas.clientWidth * density);
    canvas.height = Math.round(canvas.clientHeight * density);
    if (ready) draw();
  }).observe(canvas);
  new IntersectionObserver(([seen]) => {
    onScreen = seen?.isIntersecting ?? true;
    run();
  }).observe(canvas);

  void (async () => {
    // the two duelists and the backdrop first; the crowd steps in as its pictures arrive
    const catalog = fetch("/assets/characters.json").then((r) => r.json() as Promise<Entry[]>), // our own file, checked by tests/content.test.ts
      bring = async (id: string) => {
        const entry = (await catalog).find((c) => c.id === id);
        if (!entry) return;
        const found = measure(entry, await load(entry.url));
        if (found) art.set(id, found);
      };
    const slow = setTimeout(() => log.replaceChildren(h("p", {}, "Still loading the example fight…")), 6000),
      extras = [
        load("/assets/scene/island.webp").then((image) => (background = image)),
        document.fonts.load("650 80px Fraunces"),
      ];
    await Promise.allSettled([
      bring(STREAMER),
      bring(RIVAL),
      Promise.race([Promise.allSettled(extras), new Promise((go) => setTimeout(go, 4000))]), // the fight can start without them
    ]);
    clearTimeout(slow);
    if (!art.has(STREAMER) || !art.has(RIVAL)) {
      pauseButton.hidden = true;
      const sorry = "The example fight couldn't load. Reload the page to try again. Signing in works without it.";
      return log.replaceChildren(h("p", {}, sorry));
    }
    ready = true;
    begin();
    run();
    for (const id of CROWD) bring(id).catch(() => {}); // a fighter whose picture fails is left out
  })();

  const start = (name: string, asked = true) => {
    begin = () => {
      const star = gather(name || NOBODY);
      if (asked || !calm) return void story(star);
      add("kai", RIVAL, 130, 0.85, { face: -1 });
      void rounds();
    };
    setPaused(false);
    if (ready) begin();
  };
  start(channel, false);
  return { start };
}
