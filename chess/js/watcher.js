// Compares what the camera sees with where the pieces should be.
//
// The recognition model gives, for every square, how likely each of 13 things is (6 white pieces, 6 black, empty).
// It can take a bishop for a pawn, but it rarely gets a square's colour wrong. In the starting position it even answers from
// habit: with the king and queen swapped it still reports the queen on d1. So the setup check can't rely on kinds either.
// Colours it does get right. In any position each legal move leaves a
// different pattern of white, black and empty squares (promotions aside), so that pattern alone tells which move was played.
// Where a colour is misread, on a glaring white square say, it usually stays misread. So what counts is what changed since
// the board last matched the game.

// The library's label order
const SYMBOLS = ["b", "k", "n", "p", "q", "r", "B", "K", "N", "P", "Q", "R", null];
const BLACK = 0, WHITE = 1, EMPTY = 2;
const sideOf = (symbol) => (symbol === null ? EMPTY : symbol === symbol.toLowerCase() ? BLACK : WHITE);

// Readings are averaged over about this long, in ms, so one bad frame doesn't count
const MEMORY = 420;
// How likely a side must be for a square to count as showing it, and how unlikely for it to count as contradicted
const SHOWN = 0.6;
const CONTRADICTED = 0.3;

const odds = (sides, s, one, other) => Math.log(Math.max(sides[s * 3 + one], 0.02) / Math.max(sides[s * 3 + other], 0.02));

// Something seen on a square that should be empty
export const isGhost = ({ wanted, seen }) => wanted === null && seen !== null;

export class BoardWatcher {
  constructor() {
    this.reset();
  }

  reset() {
    this.mean = null;
    this.sides = new Float64Array(64 * 3);
    this.settled = null; // `sides` when the board last matched the game, and the pieces it had
    this.settledAs = null;
    this.shown = new Int8Array(64).fill(-1);
    this.time = 0;
    this.drift = 1; // how far the last reading was from the average
    this.count = 0;
    this.changedAt = 0;
  }

  // One reading: 64 squares (a1, b1 ... h8) of 13 likelihoods
  push(update, now) {
    const blend = this.mean === null ? 1 : 1 - Math.exp(-Math.max(1, now - this.time) / MEMORY);
    this.mean ??= update.map((row) => row.slice());
    this.time = now;
    this.count += 1;
    this.drift = 0;
    for (let s = 0; s < 64; s++) {
      const mean = this.mean[s];
      const sides = [0, 0, 0], fresh = [0, 0, 0];
      for (let l = 0; l < 13; l++) {
        mean[l] += blend * (update[s][l] - mean[l]);
        sides[sideOf(SYMBOLS[l])] += mean[l];
        fresh[sideOf(SYMBOLS[l])] += update[s][l];
      }
      this.drift = Math.max(this.drift, ...sides.map((p, i) => Math.abs(p - fresh[i])));
      this.sides.set(sides, s * 3);
      const top = sides.indexOf(Math.max(...sides));
      if (sides[top] > SHOWN && top !== this.shown[s]) {
        this.shown[s] = top;
        this.changedAt = now;
      }
    }
  }

  get ready() {
    return this.count >= 3;
  }

  // The board matches the game and shows this. Remembers how it reads now. While a piece is still on its way somewhere the
  // reading is changing, and remembering that would make the change invisible, so then it does nothing and returns false.
  settle(placement, now) {
    if (this.stillFor(now) < 500 || this.drift > 0.2) return false;
    for (let s = 0; s < 64; s++) {
      if (this.side(s, placement[s]) >= 0.5 || this.settled === null || this.settledAs[s] !== placement[s]) continue;
      if (this.settled[s * 3 + sideOf(placement[s])] >= 0.5) return false;
    }
    this.settled = this.sides.slice();
    this.settledAs = placement;
    this.settledKinds = placement.map((symbol, s) => (symbol === null ? 0 : this.mean[s][SYMBOLS.indexOf(symbol)]));
    return true;
  }

  // How a square read when the board last matched, if what stood there then is what `placement` has there, otherwise null
  #usual(square, symbol) {
    return this.settled !== null && sideOf(this.settledAs[square]) === sideOf(symbol) ? this.settled : null;
  }

  // How long no square has changed between white, black and empty, in ms
  stillFor(now) {
    return now - this.changedAt;
  }

  // The likelihood that a square holds a piece of the same colour as `symbol` (or is empty, for null)
  side(square, symbol) {
    return this.sides[square * 3 + sideOf(symbol)];
  }

  // What a square most likely holds
  seen(square) {
    const mean = this.mean?.[square];
    if (!mean) return { symbol: null, sure: 0 };
    const top = mean.indexOf(Math.max(...mean));
    return { symbol: SYMBOLS[top], sure: mean[top] };
  }

  // The squares that don't show what `placement` has there, by colour only. One that read the same way while the board
  // matched is a misreading.
  differences(placement) {
    const wrong = [];
    for (let s = 0; s < 64; s++) {
      if (this.side(s, placement[s]) >= CONTRADICTED) continue;
      const wanted = sideOf(placement[s]), seen = [0, 1, 2].reduce((best, side) => (this.sides[s * 3 + side] > this.sides[s * 3 + best] ? side : best), 0);
      const usual = this.#usual(s, placement[s]);
      if (usual !== null && odds(this.sides, s, seen, wanted) - odds(usual, s, seen, wanted) < 1.2) continue;
      wrong.push({ square: s, wanted: placement[s], seen: this.seen(s).symbol });
    }
    return wrong;
  }

  // How much one square speaks for `after` rather than `before` (a log ratio), beyond what it already did when the board last matched.
  // `behind`: whether the piece that moved can stand in front of it now.
  evidence(square, before, after, behind = false) {
    const [one, other] = [sideOf(after), sideOf(before)];
    if (one === other) return 0;
    const usual = this.#usual(square, before);
    const plain = odds(this.sides, square, one, other) - (usual === null ? 0 : Math.max(0, odds(usual, square, one, other)));
    if (after !== null || behind || usual === null || this.settledAs[square] !== before) return plain;
    // A square can go on looking occupied after its piece has left, when a taller one stands behind it. But then it no longer
    // looks like the piece that was there.
    const [was, is] = [this.settledKinds[square], this.mean[square][SYMBOLS.indexOf(before)]];
    const gone = Math.log(was / Math.max(is, 0.02));
    return was > 0.6 && gone > 2 ? Math.max(plain, gone - 1.5) : plain;
  }

  // How far a square has moved from `before` towards `after` since the board last matched (a log ratio)
  news(square, before, after) {
    const [one, other] = [sideOf(after), sideOf(before)];
    const usual = this.#usual(square, before);
    return odds(this.sides, square, one, other) - (usual === null ? 0 : odds(usual, square, one, other));
  }

  // The evidence over all the squares a move changed. `behind`: those that the moved piece can hide from the camera.
  gain({ changed, after }, before, behind = []) {
    return changed.reduce((sum, s) => sum + this.evidence(s, before[s], after[s], behind.includes(s)), 0);
  }

  // The move, out of `candidates` (see candidatesOf), that best explains the board, or null when none clearly does.
  // `now` is what stood on the board before it. A promotion comes back with `choose` set when the new piece can't be told.
  //
  // Two witnesses count: what the model makes of each square, and `looks`, which says of a candidate how far the picture bears
  // it out: { sum, refused, unsure }, a log ratio, whether the picture rules it out, and the squares it can't tell anything of.
  // Without a picture to compare with, `looks` is null and the model has to be surer. `spare` says how many squares of the rest of
  // the board look off with a candidate, for no reason that would rule it out, or null when it is ruled out.
  explain(candidates, now, { looks = null, spare = () => 0 } = {}) {
    const all = candidates.map((candidate) => {
      const gain = this.gain(candidate, now, looks?.(candidate).behind);
      return { candidate, gain, total: gain + (looks?.(candidate).sum ?? 0) };
    });
    const most = Math.max(...all.map(({ total }) => total));
    const ranked = all.filter(({ total }) => total >= most - 8).map((entry) => {
      const odd = spare(entry.candidate);
      return { ...entry, odd, total: entry.total - 2.5 * odd };
    }).filter(({ odd }) => odd !== null).sort((a, b) => b.total - a.total);
    const [first] = ranked;
    if (first === undefined) return null;
    const { uci, after, changed } = first.candidate;
    const stem = uci.slice(0, 4);
    const next = ranked.find(({ candidate }) => candidate.uci.slice(0, 4) !== stem);
    const lead = next ? first.total - next.total : Infinity;
    if (lead < 1.6 || (first.odd > 0 && (first.gain < 7 || lead < 3))) return null;
    // Where a piece arrived it has to be plain to see, and news. The square it left can be less clear. When castling, one of the
    // two will do if all four squares together are beyond doubt.
    const arrivals = changed.filter((s) => after[s] !== null);
    const least = arrivals.length > 1 && first.gain >= 7 ? Math.max : Math.min;
    const plain = least(...arrivals.map((s) => this.side(s, after[s])));
    const news = least(...arrivals.map((s) => this.news(s, now[s], after[s])));
    if (news < 1.5) return null;
    if (looks === null) {
      if (first.gain < 6 || plain < 0.8) return null;
    } else {
      const { refused, unsure } = looks(first.candidate);
      if (refused || (plain < 0.85 && arrivals.some((s) => unsure.includes(s)))) return null;
      if (!((first.gain >= 3.6 && plain >= 0.5) || (first.gain >= 2.6 && plain >= 0.8))) return null;
    }
    if (uci.length === 4) return { uci, choose: false, gain: first.gain, plain };
    // The four promotions of a pawn move leave the same pattern, so here the kind of piece decides
    const square = changed.find((s) => after[s] !== null);
    const best = candidates.filter((c) => c.uci.startsWith(stem)).map((c) => ({ uci: c.uci, p: this.mean[square][SYMBOLS.indexOf(c.after[square])] })).sort((a, b) => b.p - a.p)[0];
    return best.p >= SHOWN ? { uci: best.uci, choose: false } : { uci: `${stem}q`, choose: true };
  }
}
