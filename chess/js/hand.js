// Compares a small grey picture of the board with ones taken when the board matched the game.
// That tells whether a hand is still over the board, and which squares look exactly as they did.
import { boardToPicture } from "./scene.js";

export const SIDE = 64; // the pictures compared are this many pixels wide and high,
export const DETAIL = 5; // and are made from ones this many times larger, so they can be lined up by fractions of a pixel
const LARGE = SIDE * DETAIL;
// Pieces coming and going explain nearly all of what changed on a clear board. A hand leaves more than this share unexplained.
export const STRANGE = 0.008;

// The part of the camera picture to compare: the board with a margin, as tall pieces and arms reach past its edges
export const areaOf = (corners) => {
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  const top = Math.max(0.15 * h, 0.25 * w);
  return { x: x - 0.15 * w, y: y - top, width: 1.3 * w, height: h + top + 0.15 * h };
};

const middleOf = (values) => {
  // The median, by counting, as differences are whole numbers from -255 to 255
  const counts = new Int32Array(511);
  for (const v of values) counts[v + 255] += 1;
  let seen = 0;
  for (let i = 0; i < 511; i++) if ((seen += counts[i]) * 2 >= values.length) return i - 255;
  return 0;
};

// How far a pixel has to shift to count as changed, out of 255: less in a dim or flat picture, where a piece stands out less
const stepOf = (picture) => {
  const sorted = Uint8Array.from(picture).sort();
  const range = sorted[Math.floor(sorted.length * 0.97)] - sorted[Math.floor(sorted.length * 0.03)];
  return Math.max(9, Math.min(20, 0.13 * range));
};

// Which pixels differ (1 or 0), leaving out a change in the light: the brightness and contrast that suit most pixels
const compare = (now, before, step) => {
  const n = now.length, difference = new Int16Array(n);
  for (let i = 0; i < n; i++) difference[i] = now[i] - before[i];
  const shift = middleOf(difference);
  let count = 0, x = 0, y = 0, xx = 0, xy = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(difference[i] - shift) > 28) continue;
    count += 1; x += before[i]; y += now[i]; xx += before[i] * before[i]; xy += before[i] * now[i];
  }
  const spread = count * xx - x * x;
  const gain = spread > 0 ? Math.max(0.7, Math.min(1.4, (count * xy - x * y) / spread)) : 1;
  const base = count > 0 ? (y - gain * x) / count : shift;
  const flags = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (Math.abs(now[i] - gain * before[i] - base) > step) flags[i] = 1;
  return flags;
};
// The pixels that differ along with those around them. Leaves out thin lines, which are edges that shifted by a hair: a hand is a patch.
const patchesOf = (flags) => {
  const patches = [];
  for (let j = 1; j < SIDE - 1; j++) for (let i = 1; i < SIDE - 1; i++) {
    const at = j * SIDE + i;
    if (flags[at] === 0) continue;
    let near = 0;
    for (const row of [at - SIDE, at, at + SIDE]) near += flags[row - 1] + flags[row] + flags[row + 1];
    if (near >= 5) patches.push(at);
  }
  return patches;
};
const countOf = (flags) => flags.reduce((sum, f) => sum + f, 0);

// Sums over any rectangle of a large picture in one step
const sumsOf = (large) => {
  const sums = new Uint32Array((LARGE + 1) ** 2);
  for (let j = 0; j < LARGE; j++) {
    let line = 0;
    for (let i = 0; i < LARGE; i++) {
      line += large[j * LARGE + i];
      sums[(j + 1) * (LARGE + 1) + i + 1] = sums[j * (LARGE + 1) + i + 1] + line;
    }
  }
  return sums;
};
// The large picture made small, moved by a whole number of its own pixels. The edge repeats where it runs out.
const shrink = (sums, right = 0, down = 0) => {
  const small = new Uint8Array(SIDE * SIDE), clamp = (v) => Math.max(0, Math.min(LARGE, v));
  for (let j = 0; j < SIDE; j++) {
    const t = clamp(Math.min(j * DETAIL + down, LARGE - DETAIL)), b = clamp(Math.max(t + DETAIL, DETAIL));
    for (let i = 0; i < SIDE; i++) {
      const l = clamp(Math.min(i * DETAIL + right, LARGE - DETAIL)), r = clamp(Math.max(l + DETAIL, DETAIL));
      const w = LARGE + 1;
      small[j * SIDE + i] = (sums[b * w + r] - sums[t * w + r] - sums[b * w + l] + sums[t * w + l]) / ((r - l) * (b - t));
    }
  }
  return small;
};

// Which way pieces stand up in the picture, as a vector for a height of one square where a square is one pixel wide.
// Seen from above a square looks square and a piece shows only its top; seen from low down it is the other way round.
const uprightOf = (at) => {
  const across = at(4.5, 4).map((v, i) => v - at(3.5, 4)[i]), along = at(4, 4.5).map((v, i) => v - at(4, 3.5)[i]);
  // The longest and shortest directions a square is seen in, from the 2x2 matrix [across along]
  const a = across[0] ** 2 + along[0] ** 2, b = across[0] * across[1] + along[0] * along[1], d = across[1] ** 2 + along[1] ** 2;
  const middle = (a + d) / 2, spread = Math.hypot((a - d) / 2, b);
  const angle = 0.5 * Math.atan2(2 * b, a - d) + Math.PI / 2; // the direction squares look squashed in
  const height = Math.sqrt(1 - Math.max(0, middle - spread) / (middle + spread));
  const sign = Math.sin(angle) > 0 ? -1 : 1; // pieces stand upwards
  return [sign * Math.cos(angle) * height, sign * Math.sin(angle) * height];
};

export class SceneWatch {
  constructor() {
    this.forget();
  }

  // The camera moved, or a new game started: nothing to compare with any more
  forget() {
    // Pictures of a board that matched the game, newest first, with the pieces it had. More than one, in case a hand was
    // resting at the edge of the newest.
    this.known = [];
    this.last = null;
    this.step = null;
    this.oddSince = 0;
    this.corners = null;
    this.strays = 0;
    this.moving = true;
    this.stirredAt = -Infinity;
  }

  // The area to look at for these board corners. Starts afresh when the board is somewhere else in the picture.
  place(corners, area = areaOf(corners)) {
    const size = Math.hypot(corners[0][0] - corners[2][0], corners[0][1] - corners[2][1]);
    // A hand can hide a corner or two and throw off where they seem to be. When the camera moves, all of them do.
    const moved = this.corners !== null && corners.filter(([x, y], i) => Math.hypot(x - this.corners[i][0], y - this.corners[i][1]) > 0.035 * size).length >= 3;
    if (!moved) this.strays = 0;
    else if (!this.moving) this.strays += 1;
    if (this.corners === null || this.strays >= 4) {
      this.forget();
      this.corners = corners;
      this.area = { ...area };
      this.#findPixels();
    }
    return this.area;
  }

  // For each square: `cells`, the pixels of its middle and of the lower half of a piece on it, and `bodies`, every pixel a
  // piece on it could cover, up to the tallest, with room for its shadow
  #findPixels() {
    const at = boardToPicture(this.corners), { x, y, width, height } = this.area;
    const pixel = (px, py) => {
      const i = Math.floor(((px - x) / width) * SIDE), j = Math.floor(((py - y) / height) * SIDE);
      return i >= 0 && i < SIDE && j >= 0 && j < SIDE ? j * SIDE + i : -1;
    };
    const up = uprightOf(at);
    this.cells = [];
    this.bodies = [];
    for (let s = 0; s < 64; s++) {
      const file = s % 8, row = 7 - Math.floor(s / 8);
      const [left, right] = [at(file, row + 0.5), at(file + 1, row + 0.5)];
      const wide = Math.hypot(right[0] - left[0], right[1] - left[1]);
      const cell = new Set(), body = new Set();
      for (let u = -0.4; u < 1.45; u += 0.1) for (let v = -0.4; v < 1.45; v += 0.1) {
        const [px, py] = at(file + u, row + v);
        const on = u > 0.05 && u < 0.95 && v > 0.05 && v < 0.95;
        const lifted = (h) => pixel(px + up[0] * h * wide, py + up[1] * h * wide);
        for (let h = 0; h <= (on ? 1.9 : 0); h += 0.12) body.add(lifted(h));
        if (u > 0.15 && u < 0.85 && v > 0.15 && v < 0.85) for (const h of [0, 0.45]) cell.add(lifted(h));
      }
      cell.delete(-1);
      body.delete(-1);
      this.cells.push([...cell]);
      this.bodies.push(body);
    }
  }

  // One picture, taken of `area` at LARGE x LARGE pixels, out of a camera picture of the size `frame`. `shows`: the pieces on
  // the board when it matches the game, otherwise null. Returns whether the picture is moving.
  look(large, now, shows, frame = null) {
    this.frame = frame;
    const sums = sumsOf(large);
    return this.see(shrink(sums), now, shows, sums);
  }

  // Which pixels the camera can see (1 or 0): the area can reach past the edge of its picture
  #inFrame() {
    const inside = new Uint8Array(SIDE * SIDE).fill(1);
    if (!this.frame) return inside;
    const { x, y, width, height } = this.area;
    for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
      const left = x + (i / SIDE) * width, top = y + (j / SIDE) * height;
      if (left < 0 || top < 0 || left + width / SIDE > this.frame.width || top + height / SIDE > this.frame.height) inside[j * SIDE + i] = 0;
    }
    return inside;
  }

  see(picture, now, shows, sums = null) {
    this.step ??= stepOf(picture);
    const shifted = this.last === null ? null : compare(picture, this.last, this.step);
    const moving = shifted === null || countOf(shifted) >= 0.006 * picture.length;
    this.moving = moving;
    if (moving || this.cells.some((pixels) => pixels.reduce((sum, i) => sum + shifted[i], 0) >= 0.2 * pixels.length)) this.stirredAt = now;
    this.last = picture;
    this.#compareAll();
    // A knock to the phone or the board moves everything a little
    if (sums !== null && !moving && this.known.length > 0 && countOf(this.known[0].flags) > 0.02 * picture.length) this.#lineUp(sums);
    if (shows === null) return moving;
    const odd = this.strange(shows);
    if (odd !== null && odd > STRANGE) this.oddSince ||= now;
    else this.oddSince = 0;
    // Keeps up with the light. A lasting difference on a matching board isn't a hand after all.
    if (this.stirredAt !== now && (this.oddSince === 0 || now - this.oddSince > 4000)) this.accept(shows);
    return moving;
  }

  // For how long no square has looked any different, in ms
  quietFor(now) {
    return now - this.stirredAt;
  }

  #compareAll() {
    if (this.known.length === 0) return;
    const inside = this.#inFrame();
    for (const known of this.known) {
      known.flags = compare(this.last, known.picture, this.step);
      for (let i = 0; i < inside.length; i++) if (inside[i] === 0 || known.inside[i] === 0) known.flags[i] = 0;
      known.patches = patchesOf(known.flags);
    }
  }

  // Finds the shift that makes the picture match the newest known one again, and moves the area to look at by as much
  #lineUp(sums) {
    const [{ picture: goal }] = this.known;
    const score = ([right, down]) => countOf(compare(shrink(sums, right, down), goal, this.step));
    let best = [0, 0], least = score(best);
    const start = least;
    for (const [reach, stride] of [[24, 6], [4, 2], [1, 1]]) {
      const [r, d] = best;
      for (let i = -reach; i <= reach; i += stride) for (let j = -reach; j <= reach; j += stride) {
        const s = score([r + i, d + j]);
        if (s < least) { least = s; best = [r + i, d + j]; }
      }
    }
    if (least > 0.75 * start) return;
    const dx = (best[0] / LARGE) * this.area.width, dy = (best[1] / LARGE) * this.area.height;
    this.area.x += dx;
    this.area.y += dy;
    this.corners = this.corners.map(([x, y]) => [x + dx, y + dy]);
    this.last = shrink(sums, ...best);
    this.#compareAll();
  }

  // The board as it is now is right, and shows these pieces
  // `calm`: whether it's certain that no hand was in the way. `fresh`: squares a piece was put on or taken from just now, which
  // can still look a little different once the hand has let go. `doubts`: squares that didn't read right at the time.
  accept(shows, { calm = true, fresh = [], doubts = [] } = {}) {
    if (this.last === null) return;
    const entry = { picture: this.last, shows, calm, fresh, doubts, inside: this.#inFrame(), flags: new Uint8Array(this.last.length), patches: [] };
    const unchanged = this.known[0]?.shows.every((symbol, s) => symbol === shows[s]);
    // One picture per position
    this.known = [entry, ...this.known.slice(unchanged ? 1 : 0)].slice(0, 4);
    this.step = stepOf(this.last);
    this.oddSince = 0;
  }

  // The share of the picture that is neither as it was nor explained by the pieces standing as `placement` now, or by
  // something going on at the squares in `besides`. Null when there is nothing to compare with.
  strange(placement, besides = []) {
    let least = null;
    for (const { shows, patches } of this.known) {
      const bodies = placement.flatMap((symbol, s) => (symbol === shows[s] && !besides.includes(s) ? [] : [this.bodies[s]]));
      const odd = patches.reduce((sum, i) => (bodies.some((body) => body.has(i)) ? sum : sum + 1), 0);
      least = Math.min(least ?? 1, odd / (SIDE * SIDE));
    }
    return least;
  }

  // How much of a square looks different from when the board last matched, from 0 to 1, or null when it can't be told
  changedAt(square) {
    if (this.known.length === 0) return null;
    const pixels = this.cells[square];
    return pixels.reduce((sum, i) => sum + this.known[0].flags[i], 0) / pixels.length;
  }

  // As changedAt, leaving out what a piece coming to or going from one of `others` could have changed. Null when that hides
  // most of the square.
  changedApart(square, others) {
    if (this.known.length === 0) return null;
    const pixels = this.cells[square].filter((i) => !others.some((other) => this.bodies[other].has(i)));
    return pixels.length < 0.4 * this.cells[square].length ? null : pixels.reduce((sum, i) => sum + this.known[0].flags[i], 0) / pixels.length;
  }

  // The squares that look different although nothing should have changed on them, with the pieces standing as `placement`
  altered(placement, share = 0.35) {
    const [known] = this.known;
    if (known === undefined) return [];
    const moved = placement.flatMap((symbol, s) => (symbol === known.shows[s] ? [] : [s]));
    return placement.flatMap((symbol, s) => (symbol === known.shows[s] && this.changedAt(s) >= share && this.changedApart(s, moved) >= share ? [s] : []));
  }

  // Whether a piece on `by` can hide much of `square` from the camera, as one seen from low down hides the square behind it
  hides(by, square) {
    if (this.corners === null) return false;
    const pixels = this.cells[square], body = this.bodies[by];
    return pixels.filter((i) => body.has(i)).length >= 0.45 * pixels.length;
  }

  // What a square had when the board last matched, if it looks the same now, otherwise undefined
  unchanged(square) {
    const share = this.changedAt(square);
    return share !== null && share < 0.12 ? this.known[0].shows[square] : undefined;
  }
}
