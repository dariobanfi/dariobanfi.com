// A drawn chessboard seen in perspective, the way the phone should see the real one.
// Also the maths that lays a flat board over the camera picture.
import { pieceMarkup } from "./pieces.js";

// The 3x3 matrix that takes board squares (0..8 across, 0..8 down from a8) to four picture points a8, h8, h1, a1
export const boardToPicture = (corners) => {
  const from = [[0, 0], [8, 0], [8, 8], [0, 8]];
  const rows = [];
  corners.forEach(([X, Y], i) => {
    const [x, y] = from[i];
    rows.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X], [0, 0, 0, x, y, 1, -Y * x, -Y * y, Y]);
  });
  for (let c = 0; c < 8; c++) {
    let pivot = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    if (Math.abs(rows[c][c]) < 1e-9) return null;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = rows[r][c] / rows[c][c];
      for (let j = c; j < 9; j++) rows[r][j] -= k * rows[c][j];
    }
  }
  const h = rows.map((row, i) => row[8] / row[i]);
  return (x, y) => {
    const w = h[6] * x + h[7] * y + 1;
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
  };
};

// How steeply the camera looks down on a board with these corners, in degrees: 90 is straight from above. Seen at a slant, a
// square in the middle of the board looks squashed, and by how much tells the angle.
export const steepnessOf = (corners) => {
  const at = boardToPicture(corners);
  if (at === null) return 90;
  const [right, left, down, up] = [at(4.5, 4), at(3.5, 4), at(4, 4.5), at(4, 3.5)];
  const [ax, ay, bx, by] = [right[0] - left[0], right[1] - left[1], down[0] - up[0], down[1] - up[1]];
  const middle = (ax ** 2 + ay ** 2 + bx ** 2 + by ** 2) / 2;
  const spread = Math.sqrt(Math.max(0, middle ** 2 - (ax * by - ay * bx) ** 2));
  return (Math.asin(Math.sqrt(Math.max(0, middle - spread) / (middle + spread))) * 180) / Math.PI;
};

// `turn` spins the board, `height` and `back` place the eye, in squares. Returns svg markup that fills `width` x `height`.
export const drawScene = ({ placement, width, height, turn = -24, up = 8.6, back = 10.5, zoom = 1, shiftY = 0, arrow = null }) => {
  const a = (turn * Math.PI) / 180;
  const eye = [0, -back, up];
  const pitch = Math.atan2(up, back);
  const focus = 1.32 * Math.min(width, height * 1.25) * zoom;
  const see = (file, rank, z = 0) => {
    const px = file - 4, py = rank - 4;
    const x = px * Math.cos(a) - py * Math.sin(a), y = px * Math.sin(a) + py * Math.cos(a);
    const dy = y - eye[1], dz = z - eye[2];
    const depth = dy * Math.cos(pitch) - dz * Math.sin(pitch);
    const rise = dy * Math.sin(pitch) + dz * Math.cos(pitch);
    return [width / 2 + (focus * x) / depth, height / 2 + shiftY - (focus * rise) / depth, depth];
  };
  const poly = (points) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const flat = (x0, y0, x1, y1, z = 0) => poly([see(x0, y0, z), see(x1, y0, z), see(x1, y1, z), see(x0, y1, z)]);
  let out = `<polygon class="shade" points="${flat(-0.45, -0.75, 8.75, 8.45, -0.3)}"/><polygon class="edge" points="${flat(-0.5, -0.5, 8.5, 8.5, -0.28)}"/><polygon class="rim" points="${flat(-0.5, -0.5, 8.5, 8.5)}"/><polygon class="light" points="${flat(0, 0, 8, 8)}"/>`;
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if ((r + f) % 2 === 0) out += `<polygon class="dark" points="${flat(f, r, f + 1, r + 1)}"/>`;
  if (arrow) {
    const [[f1, r1], [f2, r2]] = arrow.map((s) => [(s % 8) + 0.5, Math.floor(s / 8) + 0.5]);
    const n = Math.hypot(f2 - f1, r2 - r1), ux = (f2 - f1) / n, uy = (r2 - r1) / n;
    const p = (t, side) => see(f1 + ux * t - uy * side, r1 + uy * t + ux * side);
    out += `<polygon class="arrow" points="${poly([p(0.1, 0.1), p(n - 0.45, 0.1), p(n - 0.45, 0.3), p(n + 0.05, 0), p(n - 0.45, -0.3), p(n - 0.45, -0.1), p(0.1, -0.1)])}"/>`;
  }
  const men = placement.flatMap((symbol, s) => (symbol ? [{ symbol, at: see((s % 8) + 0.5, Math.floor(s / 8) + 0.5) }] : [])).sort((p, q) => q.at[2] - p.at[2]);
  for (const { symbol, at: [x, y, depth] } of men) {
    const k = ((focus / depth) * 1.34) / 45;
    out += `<ellipse class="under" cx="${(x + 7 * k).toFixed(1)}" cy="${(y + 1 * k).toFixed(1)}" rx="${(15 * k).toFixed(1)}" ry="${(6.5 * k).toFixed(1)}"/><g transform="translate(${(x - 22.5 * k).toFixed(1)} ${(y - 36.5 * k).toFixed(1)}) scale(${k.toFixed(3)})">${pieceMarkup(symbol)}</g>`;
  }
  return `<svg class="scene" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${out}</svg>`;
};
