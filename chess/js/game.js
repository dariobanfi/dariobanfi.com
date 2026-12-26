// One live Lichess game: follows its stream, keeps the clocks, and gets the player's moves through.
import { followGame, isPassing, sendMove } from "./lichess.js";
import { boardAfter, describeMove, START_FEN } from "./rules.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const other = (color) => (color === "white" ? "black" : "white");

export class LiveGame extends EventTarget {
  constructor(id, account) {
    super();
    this.id = id;
    this.account = account;
    this.ready = false;
    this.connected = false;
    this.color = "white";
    this.start = START_FEN;
    this.ucis = [];
    this.board = boardAfter(START_FEN, []);
    this.last = null; // the last move, described
    this.sending = null; // the player's move on its way to Lichess
    this.status = "created";
    this.winner = null;
    this.clock = null;
    this.said = null; // the last thing the opponent wrote: { text, at }
    this.draw = null; // who offers one: "me", "them" or null
    this.takeback = null;
    this.gone = null;
    this.firstMoveBy = null;
    this.stream = followGame(id, {
      onLine: (line) => this.#hear(line),
      onState: (state, error) => {
        this.connected = state === "open";
        this.#tell(state === "refused" ? "refused" : "connection", { state, error });
      },
      again: () => !this.over,
    });
  }

  #tell(type, detail = {}) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  stop() {
    this.stream.stop();
    this.stopped = true;
  }

  get over() { return !["created", "started"].includes(this.status); }
  get turn() { return this.board.position.turn; }
  get myTurn() { return this.ready && !this.over && this.sending === null && this.turn === this.color; }
  // The position the real board should show, with the player's own move even before Lichess confirms it
  get shown() { return this.sending?.after ?? this.board; }
  get opponent() { return this.players?.[other(this.color)]; }
  get myself() { return this.players?.[this.color]; }

  #hear(line) {
    if (line.type === "gameFull") {
      const player = ({ id, name, rating, title, aiLevel, provisional }) => ({
        id: id ?? null,
        name: aiLevel ? `Computer, level ${aiLevel}` : (name ?? "Anonymous"),
        title: title ?? null,
        rating: aiLevel ? null : (rating ?? null),
        provisional: Boolean(provisional),
        computer: Boolean(aiLevel),
      });
      this.players = { white: player(line.white), black: player(line.black) };
      this.color = this.players.black.id === this.account.id ? "black" : "white";
      this.start = line.initialFen === "startpos" ? START_FEN : line.initialFen;
      this.timed = Boolean(line.clock);
      this.rated = line.rated;
      const first = !this.ready;
      this.ready = true;
      this.#take(line.state, first);
    } else if (line.type === "gameState" && this.ready) {
      this.#take(line, false);
    } else if (line.type === "opponentGone") {
      this.gone = line.gone ? { until: performance.now() + (line.claimWinInSeconds ?? 0) * 1000 } : null;
      this.#tell("offers");
    } else if (line.type === "chatLine" && line.room === "player" && this.ready) {
      // Lichess's own notes ("Takeback sent") come this way too, and so does what the player wrote
      if (/^lichess$/i.test(line.username) || line.username.toLowerCase() === (this.account.name ?? this.account.id).toLowerCase()) return;
      this.said = { text: String(line.text).slice(0, 280), at: performance.now() };
      this.#tell("chat", this.said);
    }
  }

  #take(state, first) {
    const list = state.moves.split(" ").filter(Boolean);
    const board = boardAfter(this.start, list);
    const ucis = this.#ucisOf(board);
    const before = this.ucis;
    const kept = before.findIndex((uci, i) => uci !== ucis[i]);
    const back = kept >= 0; // a move was taken back
    const fresh = back ? 0 : ucis.length - before.length;

    this.board = board;
    this.ucis = ucis;
    this.last = ucis.length > 0 ? describeMove(boardAfter(this.start, ucis.slice(0, -1)), ucis.at(-1)) : null;
    const confirmed = this.sending !== null && ucis[this.sending.ply] === this.sending.uci;
    // Confirmed, or no longer possible (a takeback, or a move played on another device)
    if (this.sending !== null && ucis.length !== this.sending.ply) this.sending = null;

    this.clock = this.timed ? { white: state.wtime, black: state.btime, at: performance.now() } : null;
    const mine = this.color[0];
    const offer = (kind) => (state[mine + kind] ? "me" : state[other(this.color)[0] + kind] ? "them" : null);
    const offered = [this.draw, this.takeback];
    this.draw = offer("draw");
    this.takeback = offer("takeback");
    this.firstMoveBy = state.expiration ? performance.now() + state.expiration.millisToMove - state.expiration.idleMillis : null;
    if (fresh > 0) this.gone = null;
    const wasOver = this.over;
    this.status = state.status;
    this.winner = state.winner ?? null;

    if (first) this.#tell("begin");
    else if (back) this.#tell("takeback");
    else if (fresh > 0) this.#tell("moves", { fresh, confirmed });
    if (this.draw !== offered[0] || this.takeback !== offered[1]) this.#tell("offers", { draw: this.draw !== offered[0], takeback: this.takeback !== offered[1] });
    if (this.over && !wasOver) this.#tell("over");
    this.#tell("change");
  }

  #ucisOf(board) {
    const letter = { queen: "q", rook: "r", bishop: "b", knight: "n" };
    const name = (i) => "abcdefgh"[i % 8] + (Math.floor(i / 8) + 1);
    return board.history.map(({ move }) => name(move.from) + name(move.to) + (move.promotion ? letter[move.promotion] : ""));
  }

  // Time left in ms, as of now
  left(color) {
    if (this.clock === null) return null;
    // Neither clock runs until both sides have moved
    const running = !this.over && this.ucis.length >= 2 && this.turn === color;
    return Math.max(0, this.clock[color] - (running ? performance.now() - this.clock.at : 0));
  }

  // Sends the player's move, and keeps trying while the connection is down
  async play(uci) {
    if (!this.myTurn) return;
    const move = describeMove(this.board, uci);
    const sending = { uci: move.uci, move, ply: this.ucis.length, after: boardAfter(this.start, [...this.ucis, move.uci]), trouble: false };
    this.sending = sending;
    this.#tell("sending", { move });
    const pending = () => this.sending === sending && !this.stopped && !this.over;
    for (let attempt = 0; pending(); attempt++) {
      try {
        await sendMove(this.id, move.uci);
        // The stream confirms it
        return;
      } catch (error) {
        if (!pending()) return;
        if (!isPassing(error)) {
          // A second try is refused when the first one got through after all; the stream then shows it
          if (attempt > 0) await sleep(2500);
          if (!pending()) return;
          this.sending = null;
          this.#tell("rejected", { move, error });
          return;
        }
        sending.trouble = true;
        this.#tell("change");
        await sleep(error.status === 429 ? 10000 : Math.min(4000, 600 * 2 ** attempt));
      }
    }
  }
}

// How a finished game ended, for the player: { title, detail }
export const outcomeOf = (game) => {
  const them = game.opponent.computer ? "The computer" : game.opponent.name;
  const { status, winner } = game;
  if (status === "aborted" || status === "noStart") return { title: "Game cancelled", detail: status === "noStart" ? "The first move didn’t come in time." : "It won’t count.", result: "none" };
  if (winner === null) {
    const detail = status === "stalemate" ? "By stalemate." : status === "outoftime" ? "Time ran out, but there aren’t enough pieces left to win." : game.board.position.isInsufficientMaterial() ? "Not enough pieces left to win." : game.draw || status === "draw" ? "By agreement, repetition or the 50-move rule." : "";
    return { title: "Draw", detail, result: "draw" };
  }
  const won = winner === game.color;
  const how = {
    mate: "By checkmate.",
    resign: won ? `${them} resigned.` : "You resigned.",
    outoftime: won ? `${them} ran out of time.` : "You ran out of time.",
    timeout: won ? `${them} left the game.` : "You left the game.",
  }[status];
  return { title: won ? "You won" : "You lost", detail: how ?? "", result: won ? "won" : "lost" };
};
