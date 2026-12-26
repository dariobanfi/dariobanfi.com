// Decides, one camera reading at a time, when the real board shows a move, when it matches the game, and when it needs fixing.
import { STRANGE } from "./hand.js";
import { BoardWatcher, isGhost } from "./watcher.js";

// The model sees a move later than the picture shows it, by up to this many ms. A picture taken in between would show the new
// position and be filed under the old one.
const LAG = 1200;

// Times how long something has been so. The camera has its doubts now and then, so a lapse shorter than `slack` is forgiven.
class Lasting {
  constructor(slack) {
    this.slack = slack;
    this.key = null;
  }

  // `key`: what is so right now, or null. Returns for how long it has been, in ms.
  mark(key, now) {
    if (key !== null && key === this.key) this.at = now;
    else if (this.key === null || now - this.at > this.slack) Object.assign(this, { key, since: now, at: now });
    return key !== null && key === this.key ? now - this.since : 0;
  }
}

export class Referee {
  // `scene` is a SceneWatch, which knows whether a hand is over the board
  constructor(scene) {
    this.scene = scene;
    this.watcher = new BoardWatcher();
    // Squares that are right although the camera disagrees, and what stands there
    this.trusted = new Map();
    this.expect({ wanted: Array(64).fill(null) });
  }

  forget() {
    this.watcher.reset();
    this.trusted.clear();
    this.scene.forget();
  }

  // The game moved on. `wanted`: the pieces the real board should show. `candidates`: the player's legal moves, if it is their turn.
  // `before`: the pieces before the opponent's move, when that move is still to be made on the real board. `first`: the board has
  // to be put right before any move counts, as after a takeback, when it still shows the move taken back.
  expect({ wanted, candidates = [], before = null, first = false }) {
    Object.assign(this, { wanted, candidates, before, first });
    this.settled = before === null && !first; // the board has shown this position
    this.matches = 0; // readings in a row that match it
    this.solid = false; // it matches, and nothing is going on
    this.wrong = []; // where it doesn't match
    this.wrongSince = new Map();
    this.refused = new Set(); // moves the player said they didn't make, as the first four letters of their names
    this.excused = []; // wrong squares the player has been told about
    this.excusedAt = 0;
    this.stillSince = null;
    this.found = null; // the player's move, as the model reads it
    this.hint = null; // and as the tracker has it
    this.likely = null; // and as the picture alone has it
    // How long things have been so: the opponent's move by what the model reads, by both, and by the picture alone; what is
    // wrong being elsewhere; pieces that aren't there; the player's move by the picture
    this.readFor = new Lasting(300);
    this.eitherFor = new Lasting(700);
    this.redrawnFor = new Lasting(700);
    this.elsewhereFor = new Lasting(700);
    this.ghostsFor = new Lasting(0);
    this.sureFor = new Lasting(700);
    this.likelyFor = new Lasting(700);
  }

  // The library's move tracker thinks the player made this move
  suggest(uci, now) {
    if (this.candidates.length > 0 && this.hint === null && !this.refused.has(uci.slice(0, 4))) this.hint = { uci, since: now };
  }

  // The player says these squares are right, whatever the camera makes of them. The picture to compare with is taken anew.
  trust(squares) {
    this.#takeAsRight(squares);
    this.scene.accept(this.wanted, { calm: false });
  }

  #takeAsRight(squares) {
    for (const s of squares) this.trusted.set(s, this.wanted[s]);
  }

  // The player says they made this move. So its squares are right, although the camera may not be able to see it.
  vouch(uci) {
    const move = this.candidates.find((candidate) => candidate.uci === uci);
    for (const s of move?.changed ?? []) this.trusted.set(s, move.after[s]);
  }

  // The player says they didn't make this move
  refuse(uci) {
    this.refused.add(uci.slice(0, 4));
    this.found = this.hint = this.likely = null;
  }

  get #open() {
    return this.refused.size === 0 ? this.candidates : this.candidates.filter(({ uci }) => !this.refused.has(uci.slice(0, 4)));
  }

  // The player has been told these squares look wrong. If they play on without touching them, the board was right after all.
  excuse(squares, now) {
    this.excused = squares;
    this.excusedAt = now;
  }

  // The pieces on the board while it plainly matches the game, otherwise null
  get shows() {
    return this.solid ? this.wanted : null;
  }

  // Where the camera disagrees with `placement`, leaving out misreadings: squares known to be right, and those where the
  // picture hasn't changed since the board last matched. No piece has come or gone in the filmed games without changing 0.04
  // of its square or more.
  #differences(placement) {
    const known = this.#known;
    return this.watcher.differences(placement).filter(({ square, wanted }) => {
      const same = known !== null && known.shows[square] === wanted;
      // Being taken as right only lasts until the picture changes there
      if (this.trusted.has(square) && this.trusted.get(square) === wanted && !(same && !known.fresh.includes(square) && this.scene.changedAt(square) >= 0.2)) return false;
      if (!same || known.doubts.includes(square)) return true;
      return this.scene.changedAt(square) >= (this.watcher.side(square, wanted) > 0.06 ? 0.12 : 0.035);
    });
  }

  // Whether a square that reads wrong is no news: the player knows of it, or it read wrong already when the board last matched.
  // And nothing has changed there since.
  #doubted(square) {
    const known = this.#known;
    if (known === null) return this.excused.includes(square);
    return (known.doubts.includes(square) || this.excused.includes(square)) && known.shows[square] === this.wanted[square] && this.scene.changedAt(square) < 0.1;
  }

  // Whether the pieces standing as `placement` explain the whole picture, so no hand is over the board. Null when it can't be told.
  #clear(placement, besides) {
    const odd = this.scene.strange(placement, besides);
    return odd === null ? null : odd <= STRANGE;
  }

  // The last picture of a board that matched the game, unless a hand may have been in it
  get #known() {
    const known = this.scene.known[0];
    return known?.calm ? known : null;
  }

  // The squares where `after` differs from what the last picture showed
  #moved(after) {
    return after.flatMap((symbol, s) => (symbol === this.#known.shows[s] ? [] : [s]));
  }

  // What the picture says of a candidate move: `sum`, a log ratio, for or against it; `refused`, when the picture rules it out;
  // `unsure`, the squares it can't tell anything of; `behind`, those the moved piece can now hide. Null without a picture.
  #looks({ changed, after }) {
    const known = this.#known;
    if (known === null) return null;
    const { scene } = this;
    const moved = this.#moved(after);
    const result = { sum: 0, refused: false, unsure: [], behind: changed.filter((s) => after[s] === null && changed.some((other) => after[other] !== null && scene.hides(other, s))) };
    let seen = 0, most = 0;
    for (const s of changed) {
      const share = scene.changedAt(s);
      most = Math.max(most, share);
      // The picture is from before the opponent's move here, or from a moment when the hand was only just letting go
      if (known.shows[s] !== this.wanted[s]) most = 1;
      if (known.shows[s] !== this.wanted[s] || (known.fresh.includes(s) && share >= 0.1)) { result.unsure.push(s); continue; }
      const apart = share >= 0.1 ? scene.changedApart(s, moved.filter((other) => other !== s)) : changed.some((other) => other !== s && scene.hides(other, s)) ? null : share;
      if (apart === null) {
        // A piece can stand just where another was seen before, but then it has to be plain to see
        if (share < 0.07 && this.watcher.side(s, after[s]) < 0.9) result.refused = true;
        result.unsure.push(s);
        continue;
      }
      seen += apart;
      // In the filmed games, squares that a piece left or reached always changed by 0.04 or more, and nearly always by over 0.1
      if (share < 0.035) result.refused = true;
      result.sum += share < 0.035 ? -4 : share < 0.07 ? -2 : share < 0.1 ? -0.5 : apart < 0.1 ? 0 : apart < 0.2 ? 0.7 : apart < 0.35 ? 1.5 : 2.5;
    }
    // Something has to have changed. When the picture can't tell what, the model has to be sure of every square.
    if (most < 0.1 || (result.unsure.length < changed.length && seen < 0.12 && most < 1)) result.refused = true;
    const sure = (s) => this.watcher.side(s, after[s]) >= 0.85 || (after[s] === null && known.shows[s] === this.wanted[s] && scene.changedAt(s) >= 0.15);
    if (result.unsure.length === changed.length && !changed.every(sure) && changed.length < 4) result.refused = true;
    return result;
  }

  // Something seen on a square that was empty before, and that still looks as it did then, isn't there
  #ghost(difference) {
    const { square } = difference;
    return isGhost(difference) && this.before?.[square] == null && this.#known?.shows[square] === null && this.scene.changedAt(square) < 0.12;
  }

  // Whether the opponent's last move is on the board too, going by the squares that `changed` leaves alone
  #answers(changed) {
    return this.before === null || this.wanted.every((symbol, s) => symbol === this.before[s] || changed.includes(s) || this.watcher.side(s, symbol) >= this.watcher.side(s, this.before[s]));
  }

  // Whether the squares a move `changed` all look different, and the pieces standing as `after` explain the whole picture
  #redrawn({ changed, after }, share) {
    const known = this.scene.known[0];
    return known !== undefined && changed.every((s) => after[s] !== known.shows[s] && this.scene.changedAt(s) >= share) && this.#clear(after) === true;
  }

  // Whether the picture allows for one of the player's moves having been made, and the rest of the board agrees
  #couldBe(move) {
    return this.#known !== null && this.#redrawn(move, 0.12) && this.scene.strange(move.after) <= STRANGE / 2
      && this.#differences(move.after).every((difference) => move.changed.includes(difference.square) || this.#doubted(difference.square) || this.#ghost(difference));
  }

  // Whether the picture really shows it. A square also looks different when a piece that hid it goes away, so each has to do so
  // for a reason of its own, or read as it should.
  #pictured({ changed, after }) {
    const moved = this.#moved(after), own = (s) => this.#ownChange(s, moved);
    // With a picture from before the opponent's move there is more to mistake
    if (moved.length > changed.length) return moved.length <= changed.length + 4 && changed.every((s) => (after[s] === null ? this.watcher.side(s, null) >= 0.9 : own(s) >= 0.3));
    return changed.every((s) => this.scene.changedAt(s) >= 0.15 && (this.watcher.side(s, after[s]) >= 0.6 || own(s) >= 0.15));
  }

  // How much a square changed that no other of the `moved` squares accounts for, and 0 when that can't be told
  #ownChange(square, moved) {
    const known = this.#known;
    if (known.shows[square] !== this.wanted[square] || known.fresh.includes(square)) return 0;
    return this.scene.changedApart(square, moved.filter((other) => other !== square)) ?? 0;
  }

  // Whether a piece has plainly arrived where this move takes it, and only this move can have brought it there: nothing changed
  // on the squares that others would have come from. For when the piece now hides the square it left.
  #onlyWay({ uci, changed, after }) {
    const [to] = changed.filter((s) => after[s] !== null), [from] = changed.filter((s) => after[s] === null);
    const known = this.#known, same = (s) => known.shows[s] === this.wanted[s];
    if (changed.length !== 2 || !same(from) || this.scene.changedAt(from) < 0.15) return false;
    if (this.watcher.side(to, after[to]) < 0.9 || this.watcher.news(to, this.wanted[to], after[to]) < 1.5 || this.#ownChange(to, this.#moved(after)) < 0.3) return false;
    return this.candidates.every((other) => other.uci.slice(0, 2) === uci.slice(0, 2) || !other.changed.includes(to) || other.after[to] === null
      || other.changed.some((s) => other.after[s] === null && same(s) && this.scene.changedAt(s) < 0.035));
  }

  // Whether the model bears a move out on at least one of its squares
  #borneOut({ changed, after }, before) {
    return changed.some((s) => this.watcher.side(s, after[s]) >= 0.4 && this.watcher.news(s, before[s], after[s]) >= 1);
  }

  // For how long the opponent's move has looked made, in ms, although a square it touched reads poorly
  #madeFor(now) {
    const { watcher, before, wanted } = this;
    if (before === null || this.wrong.length === 0) return 0;
    const changed = wanted.flatMap((symbol, s) => (symbol === before[s] ? [] : [s]));
    const move = { changed, after: wanted };
    const plain = changed.some((s) => wanted[s] !== null && watcher.side(s, wanted[s]) >= 0.8);
    const read = plain && watcher.gain(move, before) >= 2.2 && this.wrong.every(({ square }) => changed.includes(square)) && this.#clear(wanted) !== false;
    const readFor = this.readFor.mark(read || null, now);
    const eitherFor = this.eitherFor.mark((this.#borneOut(move, before) && this.#redrawn(move, 0.15)) || null, now);
    // The move is known, so in the end it's enough that its squares and no others look different
    const redrawnFor = this.redrawnFor.mark((this.stillSince !== null && this.#redrawn(move, 0.25)) || null, now);
    return Math.max(read ? readFor + 700 : 0, eitherFor, redrawnFor - 1000);
  }

  // One reading. `moving`: whether the picture changed since the last one. Returns "matches" when the board first shows the
  // game's position, { move, choose } for the player's move, "restart" when the tracker went wrong, or null.
  read({ update, moving, now }) {
    const { watcher } = this;
    watcher.push(update, now);
    if (moving) this.stillSince = null;
    else this.stillSince ??= now;
    if (!watcher.ready) return null;

    // Nobody has to vouch for a square that has come to read right by itself
    for (const [s, symbol] of this.trusted) if (symbol === this.wanted[s] && watcher.side(s, symbol) >= 0.7) this.trusted.delete(s);
    this.wrong = this.#differences(this.wanted);
    for (const { square } of this.wrong) this.wrongSince.set(square, { since: this.wrongSince.get(square)?.since ?? now, at: now });
    for (const [square, { at }] of this.wrongSince) if (now - at > 700) this.wrongSince.delete(square);
    const still = this.stillSince === null ? 0 : now - this.stillSince;
    // Squares that read wrong are taken as right from here on when
    // - the opponent's move has been made, and they are part of it,
    const made = this.#madeFor(now) >= 1200;
    // - the player knows of them and hasn't touched them, and the picture hasn't changed there, or
    const left = this.wrong.length > 0 && this.excusedAt > 0 && now - this.excusedAt >= 4000 && still >= 2000
      && this.wrong.every(({ square }) => this.excused.includes(square) && this.#doubted(square));
    // - they show pieces that seem to have come from nowhere, on squares that look as they did, with all the others in place.
    const ghosts = this.wrong.length > 0 && this.wrong.length <= 2 && !moving && this.#clear(this.wanted) === true
      && this.wrong.every((difference) => isGhost(difference) && this.scene.unchanged(difference.square) === null);
    if (made || left || this.ghostsFor.mark(ghosts || null, now) > 1200) {
      this.#takeAsRight(this.wrong.map(({ square }) => square));
      this.wrong = [];
    }
    // Something to compare with, as soon as there is nothing going on, even if a square or two reads wrong
    const caughtUp = () => this.before === null || this.wanted.every((symbol, s) => symbol === this.before[s] || watcher.side(s, symbol) >= 0.6);
    const underWay = () => this.candidates.some((candidate) => watcher.gain(candidate, this.wanted) >= 1.5);
    if (this.#known === null && this.found === null && still >= 1000 && this.scene.quietFor(now) >= LAG && this.wrong.length <= 3 && caughtUp() && !underWay()) {
      this.scene.accept(this.wanted, { doubts: this.wrong.map(({ square }) => square) });
    }
    if (this.wrong.length === 0) {
      const move = this.candidates.length > 0 && !this.first ? this.#unread(now) : null;
      if (move !== null) return move;
      this.matches += 1;
      this.found = null;
      // A square that looks different and doesn't read right may hide a move the model missed, unless a piece was only just put there
      const doubtful = () => this.scene.altered(this.wanted).some((s) => watcher.side(s, this.wanted[s]) < 0.6 && !this.#known?.fresh.includes(s));
      this.solid = this.matches >= 2 && !moving && this.#clear(this.wanted) !== false && !doubtful()
        && this.scene.quietFor(now) >= (watcher.settle(this.wanted, now) ? 500 : LAG);
      if (this.matches < 2 || this.settled) return null;
      this.settled = true;
      this.first = false;
      this.before = null;
      return "matches";
    }
    this.matches = 0;
    this.solid = false;
    const move = this.candidates.length > 0 && !this.first ? this.#findMove(now) : null;
    if (move !== null || this.before === null) return move;
    // The opponent's move has been made, and what is wrong is elsewhere
    const elsewhere = this.wrong.every(({ square }) => this.wanted[square] === this.before[square]) && !moving && this.#clear(this.wanted) !== false;
    if (this.elsewhereFor.mark(elsewhere || null, now) > 1500) {
      this.settled = true;
      this.before = null;
      return "matches";
    }
    return null;
  }

  #findMove(now) {
    const { watcher } = this, known = this.#known;
    const looked = new Map();
    const looks = (candidate) => looked.get(candidate) ?? looked.set(candidate, this.#looks(candidate)).get(candidate);
    // The rest of the board has to agree. When the move itself is beyond doubt, one piece that seems to have come from nowhere is
    // let pass, unless the picture changed there or another move could have put it there.
    const imagined = (difference, { after }) => {
      const { square } = difference;
      if (!isGhost(difference) || this.before !== null || known === null) return false;
      if (this.#open.some((other) => other.changed.includes(square) && other.after[square] !== null && !looks(other).refused)) return false;
      return known.shows[square] !== null || this.scene.changedAt(square) < 0.12 || (this.scene.changedApart(square, this.#moved(after)) ?? 0) < 0.12;
    };
    const spare = (candidate) => {
      const { changed, after } = candidate;
      if (!this.#answers(changed) || this.#halfCastled(candidate)) return null;
      if (this.before !== null && changed.some((s) => watcher.side(s, after[s]) < 0.6)) return null;
      const elsewhere = this.#differences(after).filter(({ square }) => !changed.includes(square) && !this.#doubted(square));
      return elsewhere.length === 0 || (elsewhere.length === 1 && imagined(elsewhere[0], candidate)) ? elsewhere.length : null;
    };
    const found = watcher.explain(this.#open, this.wanted, { looks: known === null ? null : looks, spare });
    if (found?.uci !== this.found?.uci) this.found = found && { ...found, since: now, clearSince: null };
    if (this.found) return this.#released(this.found, now) ? this.#played(this.found.uci, now, this.found.choose) : null;
    const pictured = this.#fromPicture(now);
    if (pictured !== null || this.hint === null) return pictured;
    const hinted = this.candidates.find(({ uci }) => uci === this.hint.uci);
    if (hinted && this.#borneOutBy(hinted, 0.5) && spare(hinted) === 0) return this.#released(this.hint, now) ? this.#played(hinted.uci, now) : null;
    // The picture doesn't bear the tracker out
    if (hinted && now - this.hint.since < 3000) return null;
    this.hint = null;
    return "restart";
  }

  // Whether a rook move looks to be only half of castling, as the king isn't plainly where it was
  #halfCastled({ uci, changed }) {
    const castling = changed.length === 2 && this.candidates.find((other) => other.changed.length === 4 && other.uci.slice(0, 2) !== uci.slice(0, 2) && changed.every((s) => other.changed.includes(s)));
    return Boolean(castling) && castling.changed.some((s) => !changed.includes(s) && this.watcher.side(s, this.wanted[s]) < 0.6);
  }

  // Whether every square of a move reads as it should, to go with what the tracker says, and the picture doesn't speak against it
  #borneOutBy(candidate, least) {
    const { changed, after } = candidate, looks = this.#looks(candidate);
    return looks !== null && !looks.refused && changed.every((s) => this.watcher.side(s, after[s]) >= (after[s] !== null && looks.unsure.includes(s) ? 0.85 : least));
  }

  // What the model can't read, on a glaring square say, the picture may still show: one move that explains every change in it.
  // It counts when the model bears it out on one square. Otherwise it's only `likely`, and the player is asked.
  #fromPicture(now) {
    const still = this.stillSince === null ? 0 : now - this.stillSince;
    const could = this.before !== null || still < 700 ? [] : this.#open.filter((candidate) => this.#couldBe(candidate));
    const { best } = this.#favourite(could);
    const sure = best !== null && could.every(({ uci }) => uci.slice(0, 4) === best.uci.slice(0, 4)) && ((this.#pictured(best) && this.#borneOut(best, this.wanted)) || this.#onlyWay(best));
    this.likely = this.likelyFor.mark(best?.uci ?? null, now) >= 2500 ? best : null;
    if (this.sureFor.mark(sure ? best.uci : null, now) < 1500) return null;
    return this.#played(best.uci.length === 5 ? `${best.uci.slice(0, 4)}q` : best.uci, now);
  }

  // The likeliest of these candidates by both the model and the picture, and its lead over the next
  #favourite(candidates) {
    const score = (candidate) => this.watcher.gain(candidate, this.wanted) + 5 * Math.min(...candidate.changed.map((s) => this.scene.changedAt(s) ?? 0));
    const [best = null, ...others] = candidates.map((candidate) => ({ ...candidate, score: score(candidate) })).sort((a, b) => b.score - a.score);
    const next = others.find(({ uci }) => uci.slice(0, 4) !== best.uci.slice(0, 4));
    return { best, lead: next ? best.score - next.score : Infinity };
  }

  // To the model the board looks as it did before the player's move. That can be wrong when a piece takes a pawn that the model
  // had read as the taker's colour all along.
  #unread(now) {
    const pictured = this.#fromPicture(now);
    if (pictured !== null) return pictured;
    const hinted = this.hint && this.candidates.find(({ uci }) => uci === this.hint.uci);
    if (!hinted || !this.#borneOutBy(hinted, 0.6) || !this.#answers(hinted.changed)) return null;
    return this.#released(this.hint, now) ? this.#played(hinted.uci, now) : null;
  }

  // Whether the piece has been let go: a move counts once the hand is off the board
  #released(move, now) {
    const odd = this.scene.strange(this.candidates.find(({ uci }) => uci === move.uci).after);
    const held = now - move.since;
    const still = this.stillSince === null ? 0 : now - this.stillSince;
    if (odd === null) return (held >= 450 && still >= 400) || held >= 3000;
    if (odd <= STRANGE) move.clearSince ??= now;
    else move.clearSince = null;
    // The more there is that the move doesn't explain, the longer it has to stay that way: it may be the edge of a hand that is
    // still holding the piece
    const patience = 180 + 250000 * odd;
    return (move.clearSince !== null && now - move.clearSince >= patience && held >= 300) || (held >= 5000 && still >= 1500) || held >= 8000;
  }

  // The player's move. `choose`: the piece a pawn became can't be told. A square that the move left or took can go on reading
  // poorly; the move itself settles what is there.
  #played(uci, now, choose = uci.length === 5) {
    const { after, changed } = this.candidates.find((candidate) => candidate.uci === uci);
    for (const difference of this.watcher.differences(after)) {
      const { square } = difference;
      if (changed.includes(square) || this.excused.includes(square) || isGhost(difference)) this.trusted.set(square, after[square]);
    }
    this.scene.accept(after, { calm: this.#clear(after) === true || (this.stillSince !== null && now - this.stillSince >= 1500), fresh: changed });
    return { move: uci, choose };
  }

  // Whether something on the board still needs an answer
  get unsettled() {
    return this.wrong.length > 0 || this.scene.altered(this.wanted).length > 0;
  }

  // What needs fixing on the real board, if anything: { kind, squares }.
  // kind: "todo" (the opponent's move hasn't been made yet), "theirs" (it was made wrongly), "illegal" or "off". Or, when the
  // camera saw only part of the player's move: "guess" (only the move `uci` fits) or "lost" (`piece` left its square, and
  // could be on one of several).
  trouble(now) {
    if (this.likely !== null && this.found === null) return { kind: "guess", squares: this.likely.changed, uci: this.likely.uci };
    if (this.wrong.length === 0 || !this.watcher.ready) return null;
    if (this.before !== null && this.#differences(this.before).length === 0) return { kind: "todo", squares: this.wrong.map(({ square }) => square) };
    // A square that is wrong only now and then is the camera's doubt, not the player's mistake. The squares of one move don't all
    // turn wrong at once, so the first waits a little for the others.
    const age = ({ square }) => now - this.wrongSince.get(square).since;
    const wrong = this.wrong.filter((difference) => age(difference) >= 2500);
    if (wrong.length === 0 || (wrong.length < this.wrong.length && Math.max(...wrong.map(age)) < 4000)) return null;
    const squares = wrong.map(({ square }) => square);
    const clear = () => this.#clear(this.wanted, squares) !== false || (this.before === null && this.candidates.some(({ after }) => this.#clear(after, squares)));
    const still = this.stillSince === null || !clear() ? 0 : now - this.stillSince;
    if (this.before !== null) return still > 2500 ? { kind: "theirs", squares } : null;
    if (this.candidates.length === 0 || this.first) return still > 4000 ? { kind: "off", squares } : null;
    if (this.found !== null || still < 2500) return null;
    const white = this.#whiteToPlay();
    const mine = (symbol) => symbol !== null && (symbol === symbol.toUpperCase()) === white;
    const left = wrong.filter(({ wanted, seen }) => mine(wanted) && seen === null);
    const came = wrong.filter(({ square, wanted, seen }) => mine(seen) && !mine(wanted) && (this.scene.changedAt(square) ?? 1) >= 0.1);
    if (left.length <= 1 && came.length <= 1 && left.length + came.length > 0) {
      const [from, to] = [left[0]?.square, came[0]?.square];
      const fits = this.#open.filter(({ changed, after }) => (from === undefined || (changed.includes(from) && after[from] === null)) && (to === undefined || (changed.includes(to) && mine(after[to]))));
      const { best, lead } = this.#favourite(fits);
      if (best && lead >= 1.5) return { kind: "guess", squares, uci: best.uci };
      if (best && to === undefined) return { kind: "lost", squares: [from], piece: left[0].wanted };
      if (!best && from !== undefined && to !== undefined && wrong.length === 2 && this.refused.size === 0) return { kind: "illegal", squares, from, to, piece: left[0].wanted };
    }
    // More is wrong than one move explains, but one move may still stand out
    const { best, lead } = this.#favourite(this.#open);
    return best && best.score >= 5 && lead >= 3 ? { kind: "guess", squares, uci: best.uci } : { kind: "off", squares };
  }

  #whiteToPlay() {
    const { after, changed } = this.candidates[0];
    const symbol = this.wanted[changed.find((s) => this.wanted[s] !== null && after[s] === null)];
    return symbol === symbol.toUpperCase();
  }
}
