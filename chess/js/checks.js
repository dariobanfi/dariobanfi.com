// What may be wrong before and during a game, in terms a player can act on: the setup, and the picture itself.
import { boardToPicture } from "./scene.js";
import { DETAIL, SIDE } from "./hand.js";
import { pieceColor } from "./rules.js";

const LARGE = SIDE * DETAIL;

// What to do about squares that read wrong ({ square, wanted, seen }), most useful first:
// { kind: "swapped", squares }, { kind: "belongs", symbol, square } or { kind: "tooMany", square }
export const fixesFor = (wrong) => {
  const left = [...wrong], fixes = [];
  const take = (...entries) => entries.forEach((entry) => left.splice(left.indexOf(entry), 1));
  for (const one of wrong) {
    if (!left.includes(one) || one.wanted === null || one.seen === null) continue;
    const other = left.find((entry) => entry !== one && entry.wanted === one.seen && entry.seen === one.wanted);
    if (!other) continue;
    take(one, other);
    fixes.push({ kind: "swapped", squares: [one.square, other.square], symbols: [one.wanted, other.wanted] });
  }
  for (const entry of [...left]) if (entry.wanted !== null) { take(entry); fixes.push({ kind: "belongs", symbol: entry.wanted, square: entry.square }); }
  // A piece standing next to its square is already in the list as the square it's missing from
  const missing = wrong.filter(({ wanted, seen }) => wanted !== null && seen === null).map(({ wanted }) => pieceColor(wanted));
  for (const { square, seen } of left) {
    const at = missing.indexOf(seen && pieceColor(seen));
    if (at >= 0) missing.splice(at, 1);
    else fixes.push({ kind: "tooMany", square });
  }
  return fixes;
};

// Whether the pieces stand right but across the board: `side(square, symbol)` is how likely a square shows that colour
export const isTurned = (placement, side) => {
  const fits = (from) => placement.reduce((sum, symbol, s) => sum + (symbol !== null && side(from(s % 8, s >> 3), symbol) > 0.5 ? 1 : 0), 0);
  const pieces = placement.filter((symbol) => symbol !== null).length;
  return Math.max(fits((file, rank) => (7 - file) * 8 + rank), fits((file, rank) => file * 8 + 7 - rank)) >= 0.85 * pieces;
};

// How much brighter the light squares are than the dark ones, out of 255, going by the empty squares in `picture` (LARGE x
// LARGE, of `area`). Clearly below zero, the board is turned by a quarter: its light squares are where dark ones belong.
export const lightness = (picture, area, corners, isEmpty) => {
  const at = boardToPicture(corners), found = [[], []];
  if (at === null) return null;
  for (let s = 0; s < 64; s++) {
    if (!isEmpty(s)) continue;
    const file = s % 8, row = 7 - (s >> 3), values = [];
    for (const u of [0.3, 0.5, 0.7]) for (const v of [0.3, 0.5, 0.7]) {
      const [x, y] = at(file + u, row + v);
      const i = Math.floor(((x - area.x) / area.width) * LARGE), j = Math.floor(((y - area.y) / area.height) * LARGE);
      if (i >= 0 && j >= 0 && i < LARGE && j < LARGE) values.push(picture[j * LARGE + i]);
    }
    if (values.length === 9) found[(file + (s >> 3)) % 2].push(values.sort((a, b) => a - b)[4]);
  }
  const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  return found[0].length < 5 || found[1].length < 5 ? null : middle(found[1]) - middle(found[0]);
};

// What is wrong with how the board sits in the picture: "cutOff", "tooLow", "tooFar", or null
export const framingOf = ({ corners, width, height, angle, lowest }) => {
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  const edge = 0.004 * Math.max(width, height);
  if (Math.min(...xs) < edge || Math.min(...ys) < edge || Math.max(...xs) > width - edge || Math.max(...ys) > height - edge) return "cutOff";
  if (angle < lowest) return "tooLow";
  return Math.max(...xs) - Math.min(...xs) < 0.26 * width && Math.max(...ys) - Math.min(...ys) < 0.26 * height ? "tooFar" : null;
};
