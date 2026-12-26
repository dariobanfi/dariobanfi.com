// Ties it together: the three screens, what the camera sees, what Lichess says, and what the player hears.
import * as lichess from "./lichess.js";
import { LiveGame, outcomeOf } from "./game.js";
import { Eyes } from "./eyes.js";
import { Voice } from "./voice.js";
import { Referee } from "./referee.js";
import { SceneWatch } from "./hand.js";
import { BoardView } from "./board.js";
import { pieceSvg } from "./pieces.js";
import { boardToPicture, drawScene, steepnessOf } from "./scene.js";
import {
  boardAfter, candidatesOf, describeMove, moveInFigures, moveInWords, pieceColor, pieceName, placementOf, squareIndex, squareName, START_FEN,
} from "./rules.js";

const $ = (id) => document.getElementById(id);
const make = (tag, properties = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};
const cap = (text) => text[0].toUpperCase() + text.slice(1);
const lower = (text) => text[0].toLowerCase() + text.slice(1);
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

/* Remembered choices */

const TIMES = [
  { id: "5+3", minutes: 5, increment: 3 }, { id: "5+5", minutes: 5, increment: 5 }, { id: "10+5", minutes: 10, increment: 5 }, { id: "15+10", minutes: 15, increment: 10 },
  { id: "30+20", minutes: 30, increment: 20 }, { id: "none", label: "∞", name: "No clock" },
];
// On a physical board Lichess only pairs strangers for rapid games or slower, and always with a clock. Rapid starts at 8 minutes,
// counting the starting time plus 40 increments, so 5+5 is in and 5+3 is out.
const TIMES_WITH_STRANGERS = ["5+5", "10+5", "15+10", "30+20"];
const prefs = { rival: "computer", level: 3, time: "15+10", color: "white", rated: false, friend: "", facing: "environment", voice: true, echo: false };
try { Object.assign(prefs, JSON.parse(localStorage.getItem("woodpusher.prefs"))); } catch { /* first visit */ }
const keep = (changes) => {
  Object.assign(prefs, changes);
  try { localStorage.setItem("woodpusher.prefs", JSON.stringify(prefs)); } catch { /* private mode */ }
};

const voice = new Voice();
voice.on = prefs.voice;
const eyes = new Eyes($("cam"));
const scene = new SceneWatch();
const referee = new Referee(scene);
const { watcher } = referee;
const view = new BoardView($("board"), (square) => tap(square));

const screen = () => document.body.dataset.screen;
const show = (name) => { document.body.dataset.screen = name; };

/* The camera */

let modelShare = 0; // how much of the recognition model has arrived
let modelReady = false;
let fault = "";
let awake = null;

const stayAwake = async () => {
  try {
    if (eyes.stream && document.visibilityState === "visible" && (awake === null || awake.released)) awake = await navigator.wakeLock.request("screen");
  } catch { /* not on this phone, or not on low battery */ }
};

const loadModel = async () => {
  try {
    await eyes.load((share) => { modelShare = share; drawStatus(); });
    modelReady = true;
    fault = "";
  } catch (error) {
    console.error(error);
    fault = "The board recognition didn’t load. Check your connection and reload the page.";
  }
  drawStatus();
};

const cameraFault = (error) => ({
  NotAllowedError: "The camera is blocked for this page. Allow it in your browser’s settings for this site, then try again.",
  NotFoundError: "No camera found on this device.",
  NotReadableError: "Another app is using the camera. Close it and try again.",
  NotSupportedError: "This browser doesn’t give the page a camera. Open it in Safari over https.",
}[error?.name] ?? "The camera didn’t start. Try again.");

const openCamera = async (facing = prefs.facing, deviceId) => {
  voice.unlock();
  $("camera-on").disabled = true;
  try {
    await eyes.openCamera(facing, deviceId);
    keep({ facing });
    fault = "";
    referee.forget();
    setup.greeted = false;
    const cameras = await eyes.cameras();
    const current = eyes.stream?.getVideoTracks()[0]?.getSettings().deviceId;
    $("lens").replaceChildren(...cameras.map(({ deviceId: id, label }) => make("option", { value: id, textContent: label, selected: id === current })));
    $("lens").hidden = cameras.length < 3;
    stayAwake();
  } catch (error) {
    console.error(error);
    fault = cameraFault(error);
  }
  $("camera-on").disabled = false;
  drawCamera();
  drawStatus();
};

const drawCamera = () => {
  const on = eyes.stream !== null;
  $("cover").hidden = on;
  $("camtools").hidden = !on;
  if (!on) $("lines").replaceChildren();
};

// The board's outline over the camera picture, so a glance shows it has been found
const drawLines = (corners, wrong = []) => {
  const { videoWidth: w, videoHeight: h } = eyes.video;
  const lines = $("lines");
  if (corners === null || !w) return lines.replaceChildren();
  const at = boardToPicture(corners);
  if (at === null) return;
  const line = (points) => `M${points.map((p) => at(...p).map((v) => v.toFixed(1)).join(" ")).join("L")}`;
  const small = screen() === "game";
  const unit = Math.max(w, h) / (small ? 90 : 420);
  let grid = "";
  if (!small) for (let i = 1; i < 8; i++) grid += line([[i, 0], [i, 8]]) + line([[0, i], [8, i]]);
  const box = (s) => { const x = s % 8, y = 7 - Math.floor(s / 8); return `${line([[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]])}Z`; };
  lines.setAttribute("viewBox", `0 0 ${w} ${h}`);
  lines.innerHTML = `<path class="grid" stroke-width="${unit.toFixed(1)}" d="${grid}"/><path class="frame" stroke-width="${(unit * 2).toFixed(1)}" d="${line([[0, 0], [8, 0], [8, 8], [0, 8]])}Z"/><path class="off" stroke-width="${(unit * 2.4).toFixed(1)}" d="${wrong.map(box).join("")}"/>`;
};

/* The table: setting up and starting a game */

const START = placementOf(START_FEN);
// Camera angles in degrees. On 432 photos of real boards, recognition was best from 35 to 50, and clearly worse under 30.
const LOWEST = 30, GOOD = [35, 60];
const setup = { found: false, wrong: [], greeted: false, readySince: 0, angle: null };
const ongoing = new Map(); // games already on, by id
const invites = new Map(); // challenges from others, by id
let events = null;
let pairing = null; // waiting for an opponent: { text, controller }

const lookAtScene = (corners, now, shows) => scene.look(eyes.picture(scene.place(corners)), now, shows, { width: eyes.video.videoWidth, height: eyes.video.videoHeight });

const nameOf = (symbol) => `${pieceColor(symbol)} ${pieceName(symbol)}`;
const list = (parts, most) => (parts.length <= most ? parts : [...parts.slice(0, most), `${parts.length - most} more`]).join(", ").replace(/, ([^,]*)$/, " and $1");

const angleText = () => {
  const angle = Math.round(setup.angle / 5) * 5;
  return `Camera angle about ${angle}°${angle >= GOOD[0] && angle <= GOOD[1] ? ", good." : ". Around 45° works best."}`;
};

const setupText = () => {
  if (fault) return [fault, "no"];
  if (eyes.stream === null) return ["Stand the phone so the whole board is in the picture, tall pieces included.", ""];
  if (!modelReady) return [`Loading the board recognition, ${Math.round(modelShare * 100)}%`, ""];
  if (!setup.found) return ["Looking for your board. Fit all 64 squares in the picture.", ""];
  // Too low, and tall pieces hide the squares behind them
  if (setup.angle < LOWEST) return [`Board found, but pieces hide each other: the camera angle is only about ${Math.round(setup.angle / 5) * 5}°. Raise the phone, up to about 45°.`, "no"];
  if (setup.wrong.length === 0) return [`Board found, all 32 pieces in place. ${angleText()}`, "yes"];
  if (ongoing.size > 0) return ["Board found. Continue your game, or set the pieces up for a new one.", ""];
  const missing = setup.wrong.filter(({ wanted }) => wanted !== null);
  if (missing.length > 0) return [`Board found. Still to place: ${list(missing.map(({ wanted, square }) => `${nameOf(wanted)} on ${squareName(square)}`), 2)}.`, "no"];
  return [`Board found. Clear ${list(setup.wrong.map(({ square }) => squareName(square)), 3)} to start.`, "no"];
};

const drawStatus = () => {
  const [text, ok] = setupText();
  setText($("status"), text);
  $("status").dataset.ok = ok;
  $("start").disabled = eyes.stream === null || !modelReady;
};

const readTable = ({ now, good, corners, update }) => {
  if (!good) {
    if (now - eyes.goodAt > 1500) { setup.found = false; setup.readySince = 0; referee.forget(); drawLines(null); }
    return drawStatus();
  }
  watcher.push(update, now);
  lookAtScene(corners, now, setup.readySince > 0 ? START : null);
  if (!watcher.ready) return;
  const angle = steepnessOf(corners);
  setup.angle = setup.found ? setup.angle + 0.15 * (angle - setup.angle) : angle;
  setup.found = true;
  setup.wrong = watcher.differences(START);
  if (setup.wrong.length > 0) setup.readySince = 0;
  else if (setup.readySince === 0) setup.readySince = now;
  else if (!setup.greeted && now - setup.readySince > 900) {
    setup.greeted = true;
    voice.knock();
    voice.say("I can see the board. All the pieces are in place.");
  }
  drawLines(corners, setup.wrong.map(({ square }) => square));
  drawStatus();
};

const timeText = (control) => (control?.type === "clock" ? control.show ?? `${control.limit / 60}+${control.increment}` : "no clock");

const drawTable = () => {
  setText($("who"), `Signed in as ${lichess.me()?.name ?? ""}`);
  const latest = [...ongoing.values()].sort((a, b) => Number(b.isMyTurn) - Number(a.isMyTurn)).slice(0, 3);
  $("resume").replaceChildren(...latest.map((game) => make("div", { className: "card" },
    make("p", { textContent: `Your game against ${game.opponent.username} is still on.` }),
    make("div", {}, make("button", { className: "go", type: "button", textContent: "Continue", onclick: () => { voice.unlock(); if (eyes.stream === null) openCamera(); enter(game.gameId); } })))));
  $("invites").replaceChildren(...[...invites.values()].map((invite) => make("div", { className: "card" },
    make("p", { textContent: `${invite.challenger.name} wants to play: ${timeText(invite.timeControl)}, ${invite.rated ? "rated" : "not rated"}.` }),
    make("div", {},
      make("button", { className: "go", type: "button", textContent: "Accept", onclick: () => answer(invite, true) }),
      make("button", { type: "button", textContent: "Decline", onclick: () => answer(invite, false) })))));
  $("new").hidden = pairing !== null;
  $("waiting").hidden = pairing === null;
  setText($("waiting-text"), pairing?.text ?? "");
};

const answer = async (invite, yes) => {
  voice.unlock();
  invites.delete(invite.id);
  drawTable();
  try {
    if (yes) { pairing = { text: "Starting the game" }; drawTable(); }
    await (yes ? lichess.acceptChallenge(invite.id) : lichess.declineChallenge(invite.id));
  } catch (error) { stopPairing(lichess.explain(error)); }
};

const stopPairing = (problem = "") => {
  pairing?.controller?.abort();
  pairing = null;
  if (problem) { fault = problem; setTimeout(() => { if (fault === problem) { fault = ""; drawStatus(); } }, 8000); }
  drawTable();
  drawStatus();
};

const hearEvent = (event) => {
  if (event.type === "gameStart") {
    const { game } = event;
    if (game.compat?.board === false || !["standard", "fromPosition"].includes(game.variant.key)) return;
    // Lichess repeats the games already on whenever the stream reopens, so only an unknown one is the game being waited for
    if (pairing !== null && !ongoing.has(game.gameId)) return enter(game.gameId);
    ongoing.set(game.gameId, game);
  } else if (event.type === "gameFinish") {
    ongoing.delete(event.game.gameId);
  } else if (event.type === "challenge") {
    const { challenge } = event;
    if (challenge.challenger?.id === lichess.me()?.id || challenge.variant.key !== "standard" || event.compat?.board === false) return;
    invites.set(challenge.id, challenge);
    voice.say(`${challenge.challenger.name} wants to play you.`);
  } else if (event.type === "challengeCanceled") {
    invites.delete(event.challenge.id);
  } else if (event.type === "challengeDeclined" && pairing?.friend) {
    stopPairing(`${pairing.friend} said no this time.`);
  }
  drawTable();
};

const openTable = () => {
  show("table");
  ongoing.clear();
  invites.clear();
  pairing = null;
  setup.greeted = false;
  setup.readySince = 0;
  events?.stop();
  events = lichess.followEvents({
    onLine: hearEvent,
    onState: (state, error) => { if (state === "refused" && error.status === 401) leaveAccount(); },
  });
  drawTable();
  drawCamera();
  drawStatus();
  loadModel();
};

const chosenTime = () => {
  const time = TIMES.find(({ id }) => id === prefs.time);
  return time.minutes ? time : null;
};

const startGame = async () => {
  voice.unlock();
  const { rival, level, color, rated } = prefs;
  const time = chosenTime();
  const controller = new AbortController();
  const clock = time ? time.id : "no clock";
  const waiting = { controller };
  pairing = waiting;
  try {
    if (rival === "computer") {
      waiting.text = "Starting the game";
      drawTable();
      const { id } = await lichess.playComputer({ level, time, color });
      if (pairing === waiting) enter(id);
      return;
    }
    if (rival === "anyone") {
      waiting.text = `Looking for someone to play ${clock}`;
      drawTable();
      await lichess.seekPlayer({ time, color, rated, signal: controller.signal });
      // The game itself arrives as an event, a moment before or after the search closes
      setTimeout(() => { if (pairing === waiting) stopPairing("Nobody took the game. Try again or pick another time."); }, 4000);
      return;
    }
    const name = prefs.friend.trim();
    if (!name) { stopPairing("Type your friend’s Lichess name first."); return $("friend").focus(); }
    waiting.friend = name;
    waiting.text = `Waiting for ${name} to accept ${clock}`;
    drawTable();
    const outcome = await lichess.challengeFriend({ name, time, color, rated, signal: controller.signal });
    if (outcome !== "accepted" && pairing === waiting) stopPairing(outcome === "declined" ? `${name} said no this time.` : "The challenge was cancelled.");
  } catch (error) {
    if (pairing === waiting && error.name !== "AbortError") stopPairing(lichess.explain(error));
  }
};

/* The game */

let game = null;
let play = null;

// What the app knows about the real board during a game
const freshPlay = () => ({
  todo: null, // the opponent's move still to be made on the real board: { move, at, reminders }
  before: null, // the pieces before it
  trouble: null, // what needs fixing on the real board (see Referee.trouble)
  told: "", // the last trouble said aloud, and when
  toldAt: -Infinity,
  blind: false, // the camera has lost the board
  choosing: false, // picking a piece for a pawn
  picked: null, // a square tapped on the screen
  typed: null, // a move tapped on the screen, waiting for "Send"
  prompted: null, // the two above as the app itself filled them in, to ask about a move the camera saw only part of
  problem: "", // the last thing Lichess refused
  warned: new Set(), // clock warnings given
});

const enter = (id) => {
  events?.stop();
  events = null;
  pairing = null;
  game?.stop();
  play = freshPlay();
  const mine = (game = new LiveGame(id, lichess.me()));
  const on = (type, handler) => mine.addEventListener(type, (event) => { if (game === mine) { handler(event.detail); draw(); } });
  on("begin", () => {
    view.setSide(mine.color);
    eyes.begin({ start: mine.start, moves: mine.board.moves, color: mine.color });
    afterMove();
    const them = mine.opponent.computer ? "the computer" : mine.opponent.name;
    if (mine.over) return;
    if (mine.ucis.length === 0) voice.say(mine.color === "white" ? "You have white. Your move." : `You have black. Waiting for ${them}.`);
    else if (mine.last.color !== mine.color) announce();
    else voice.say(`Back in the game. Waiting for ${them}.`);
  });
  on("moves", ({ fresh }) => {
    afterMove();
    if (mine.last.color !== mine.color) announce();
  });
  on("takeback", () => { afterMove({ first: true }); voice.say("Move taken back. Put the pieces back."); });
  on("sending", ({ move }) => {
    afterMove();
    play.problem = "";
    voice.sent();
    if (prefs.echo) voice.say(moveInWords(move));
  });
  on("rejected", ({ move, error }) => {
    play.problem = `Lichess didn’t take ${move.san}. ${lichess.explain(error)}`;
    voice.trouble();
    voice.say(`Lichess didn’t take ${moveInWords(move)}.`);
    // It still stands on the board, and would only be sent again
    afterMove({ first: true });
  });
  on("refused", ({ error }) => { play.problem = lichess.explain(error); });
  on("offers", ({ draw: offered, takeback }) => {
    if (offered && mine.draw === "them") voice.say("Your opponent offers a draw.");
    if (takeback && mine.takeback === "them") voice.say("Your opponent asks to take back a move.");
  });
  on("over", () => {
    const { title, detail } = outcomeOf(mine);
    voice.say(`${title}. ${detail}`);
  });
  on("connection", () => {});
  on("change", () => {});
  show("game");
  draw();
};

// The game moved on: what should the real board show now, and which moves could come next? `first`: see Referee.expect
const afterMove = ({ first = false } = {}) => {
  Object.assign(play, { trouble: null, todo: null, before: null, typed: null, picked: null, prompted: null });
  referee.expect({ wanted: placementOf(game.shown.fen), candidates: game.myTurn ? candidatesOf(game.board) : [], first });
  if (game.sending) return;
  const fromOpponent = game.last !== null && game.last.color !== game.color;
  const position = { start: game.start, moves: game.board.moves, color: game.color, fromOpponent };
  if (first) eyes.begin(position);
  else eyes.follow(position);
};

const announce = () => {
  play.before = placementOf(boardAfter(game.start, game.ucis.slice(0, -1)).fen);
  play.todo = { move: game.last, at: performance.now(), reminders: 0 };
  referee.expect({ wanted: placementOf(game.board.fen), candidates: referee.candidates, before: play.before });
  voice.say(moveInWords(game.last));
};

const sendSeen = (uci) => {
  game.play(uci);
  draw();
};

const squaresInWords = (squares) => list(squares.map((s) => squareName(s).toUpperCase()), 2);

// Takes back the app's own question about a move, unless the player has tapped something else since
const unask = () => {
  if (play.prompted && play.prompted.typed === play.typed && play.prompted.picked === play.picked) play.typed = play.picked = null;
  play.prompted = null;
};
const ask = (answer) => {
  Object.assign(play, { typed: null, picked: null }, answer);
  play.prompted = { typed: play.typed, picked: play.picked };
};

// Tells the player about a board that doesn't match the game, once for each problem
const raise = (trouble) => {
  play.trouble = trouble;
  const { kind, squares } = trouble;
  const key = `${kind} ${squares.join()}`;
  const now = performance.now();
  if (play.told === key || now - play.toldAt < 7000) return;
  play.told = key;
  play.toldAt = now;
  referee.excuse(squares, now);
  voice.trouble();
  unask();
  if (kind === "guess") {
    ask({ typed: describeMove(game.board, trouble.uci) });
    voice.say(`Was that your move? ${moveInWords(play.typed)}. If so, tap Send.`);
  } else if (kind === "lost") {
    ask({ picked: squares[0] });
    voice.say(`I lost sight of your ${pieceName(trouble.piece)} from ${squaresInWords(squares)}. Tap the square it’s on now.`);
  } else if (kind === "theirs") voice.say(`Not quite. ${moveInWords(play.todo.move, true)}.`);
  else if (kind === "illegal") voice.say(`${cap(pieceName(trouble.piece))} from ${squareName(trouble.from).toUpperCase()} to ${squareName(trouble.to).toUpperCase()} isn’t a legal move.${game.board.position.isCheck() ? " You are in check." : ""}`);
  else voice.say(`Please check ${squaresInWords(squares)}.`);
};

const readGame = ({ now, good, corners, update }) => {
  if (!good) {
    if (now - eyes.goodAt > 5000 && now - eyes.startedAt > 6000 && !play.blind) {
      play.blind = true;
      drawLines(null);
      if (!game.over) { voice.trouble(); voice.say("I can’t see the whole board."); }
    }
    return;
  }
  if (play.blind) {
    play.blind = false;
    if (!game.over) voice.say("I can see the board again.");
  }
  const moving = lookAtScene(corners, now, referee.shows);
  if (!game.ready) return;
  const seen = referee.read({ update, moving, now });
  drawLines(corners, play.trouble?.squares);
  if (game.over) { play.trouble = null; return; }
  if (seen === "matches") {
    play.todo = null;
    voice.knock();
  } else if (seen === "restart") {
    eyes.begin({ start: game.start, moves: game.board.moves, color: game.color });
  } else if (seen?.move && game.myTurn && !play.choosing) {
    return seen.move.length === 5 ? choosePiece(seen.move) : sendSeen(seen.move);
  }
  const trouble = play.choosing ? null : referee.trouble(now);
  if (trouble === null || trouble.kind === "todo") {
    // Hands over the board, or one reaching for the phone: what was said still stands
    if (play.trouble !== null && trouble === null && referee.unsettled) return;
    play.trouble = null;
    unask();
    if (referee.wrong.length === 0) play.told = "";
    const { todo } = play;
    // A reminder, in full, for a move that still has to be made on the real board
    if (trouble && todo && now - todo.at > [14000, 45000][todo.reminders]) {
      todo.reminders += 1;
      voice.say(`Still to do. ${moveInWords(todo.move, true)}.`);
    }
  } else raise(trouble);
};

eyes.addEventListener("reading", ({ detail }) => {
  if (screen() === "game" && game) { readGame(detail); draw(); }
  else if (screen() === "table") readTable(detail);
});
eyes.addEventListener("move", ({ detail }) => { if (game?.myTurn) referee.suggest(detail.uci, performance.now()); });
eyes.addEventListener("camera-lost", () => { fault = "The camera stopped. Turn it on again."; drawCamera(); drawStatus(); if (screen() === "game") openCamera(); });

/* A pawn reaching the last rank */

const choosePiece = (uci) => {
  // Clear enough from the picture?
  const symbols = { q: "queen", r: "rook", b: "bishop", n: "knight" };
  const square = squareIndex(uci.slice(2, 4));
  play.typed = play.picked = null;
  const { symbol, sure } = watcher.seen(square);
  if (symbol && symbols[symbol.toLowerCase()] && pieceColor(symbol) === game.color && sure > 0.75) return sendSeen(uci.slice(0, 4) + symbol.toLowerCase());
  play.choosing = true;
  const dialog = $("promote");
  const mine = game;
  let left = 8;
  const finish = (letter) => {
    clearInterval(timer);
    if (dialog.open) dialog.close();
    if (game !== mine) return;
    play.choosing = false;
    if (mine.myTurn) sendSeen(uci.slice(0, 4) + letter);
  };
  const count = () => {
    if (left === 0) return finish("q");
    setText($("promote-note"), `It becomes a queen in ${left} seconds.`);
    left -= 1;
  };
  $("promote-choices").replaceChildren(...["q", "r", "b", "n"].map((letter) => {
    const button = make("button", { type: "button", onclick: () => finish(letter), ariaLabel: cap(symbols[letter]) });
    button.innerHTML = pieceSvg(game.color === "white" ? letter.toUpperCase() : letter);
    return button;
  }));
  dialog.oncancel = (event) => event.preventDefault();
  dialog.showModal();
  voice.say("Which piece? Tap it on the phone, or I take a queen.");
  const timer = setInterval(count, 1000);
  count();
};

/* Moving by hand on the screen, for when the camera can't tell */

const tap = (square) => {
  if (!game?.myTurn) return;
  const pieces = placementOf(game.board.fen);
  if (pieces[square] !== null && pieceColor(pieces[square]) === game.color) {
    play.picked = play.picked === square ? null : square;
    play.typed = null;
  } else if (play.picked !== null) {
    const uci = squareName(play.picked) + squareName(square);
    const legal = referee.candidates.filter((candidate) => candidate.uci.startsWith(uci));
    play.typed = legal.length > 0 ? describeMove(game.board, legal[0].uci) : null;
    if (legal.length === 0) play.picked = null;
  }
  draw();
};
// The app's guess was wrong. Its next best, if it has one, comes with the next reading.
const notThat = () => {
  referee.refuse(play.typed.uci);
  Object.assign(play, { typed: null, picked: null, prompted: null, trouble: null, told: "", toldAt: -Infinity });
  draw();
};
const sendTyped = () => {
  const { uci } = play.typed;
  referee.vouch(uci);
  play.typed = play.picked = null;
  if (uci.length === 5) choosePiece(uci);
  else sendSeen(uci);
};

/* Drawing the game screen */

const moveArrows = (move) => {
  const arrows = [[squareIndex(move.from), squareIndex(move.to)]];
  if (move.castle) {
    const rank = squareIndex(move.from) - (squareIndex(move.from) % 8);
    arrows.push(move.castle === "king" ? [rank + 7, rank + 5] : [rank, rank + 3]);
  }
  return arrows;
};
const inWords = (kind, text) => ({ kind, text });
const inFigures = (move) => ({ kind: "move", symbol: move.symbol, text: moveInFigures(move), becomes: move.promotion && { queen: "q", rook: "r", bishop: "b", knight: "n" }[move.promotion] });

const signalNow = () => {
  const them = game.opponent?.computer ? "the computer" : game.opponent?.name;
  const offers = [];
  if (!game.over && game.draw === "them") offers.push(["Accept the draw", () => act(lichess.answerDraw(game.id, true)), true], ["Decline", () => act(lichess.answerDraw(game.id, false))]);
  if (!game.over && game.takeback === "them") offers.push(["Allow the takeback", () => act(lichess.answerTakeback(game.id, true)), true], ["Decline", () => act(lichess.answerTakeback(game.id, false))]);
  if (!game.over && game.gone && performance.now() >= game.gone.until) offers.push(["Claim the win", () => act(lichess.claimVictory(game.id)), true]);

  if (!game.ready) return { signal: "wait", cue: "", big: inWords("words", "One moment"), sub: play.problem || "Connecting to your game." };
  if (game.over) {
    const { title, detail } = outcomeOf(game);
    return { signal: "over", cue: "", big: inWords("words", title), sub: detail, actions: [["New game", leaveGame, true], ["Open on Lichess", () => { window.open(lichess.gameUrl(game.id, game.color), "_blank", "noopener"); }]] };
  }
  if (play.typed) return { signal: "do", cue: play.typed === play.prompted?.typed ? "Was this your move?" : "Send this move?", big: inFigures(play.typed), sub: moveInWords(play.typed, true), actions: [["Send", sendTyped, true], play.typed === play.prompted?.typed ? ["No", notThat] : ["Cancel", () => { play.typed = play.picked = null; draw(); }]] };
  if (eyes.stream === null) offers.unshift(["Turn on the camera", () => openCamera(), true]);
  if (play.blind) return { signal: "check", cue: "", big: inWords("words", "Can’t see the board"), sub: "Turn the phone until all 64 squares are in the picture.", actions: offers };
  if (play.trouble) {
    const { kind } = play.trouble;
    // The camera can be wrong too
    const mistaken = ["The board is right", () => { referee.trust([...play.trouble.squares, ...referee.wrong.map(({ square }) => square)]); play.trouble = null; }];
    if (kind === "theirs") return { signal: "check", cue: `Not quite. ${cap(them)} played`, big: inFigures(play.todo.move), sub: `${moveInWords(play.todo.move, true)}.`, actions: [mistaken, ...offers] };
    if (kind === "lost") return { signal: "check", cue: `Your ${pieceName(play.trouble.piece)} left ${squareName(play.trouble.squares[0])}`, big: inWords("words", "Where is it now?"), sub: "Tap its square on the board below.", actions: [["It’s still there", () => { mistaken[1](); unask(); }], ...offers] };
    if (kind === "illegal") return { signal: "check", cue: "", big: inWords("words", "Not a legal move"), sub: game.board.position.isCheck() ? "You’re in check. Put the piece back and try another move." : "Put the piece back and try another move.", actions: offers };
    const fixes = referee.wrong.map(({ square, wanted }) => (wanted === null ? `${squareName(square)} should be empty` : `${squareName(square)} should have the ${nameOf(wanted)}`));
    return { signal: "check", cue: "The board doesn’t match the game", big: inWords("words", `Check ${squareName(play.trouble.squares[0])}`), sub: `${fixes.length > 0 ? `${cap(list(fixes, 2))}.` : ""}${referee.refused.size > 0 ? " Or tap your move on the board below." : ""}`, actions: [mistaken, ...offers] };
  }
  const drop = !game.connected ? "Connection lost. Reconnecting." : eyes.stream === null ? fault || "The camera is off. You can tap your moves on the board." : "";
  if (play.todo) return { signal: "do", cue: `${cap(them)} played`, big: inFigures(play.todo.move), sub: drop || `On your board: ${lower(moveInWords(play.todo.move, true))}.`, actions: offers };
  if (game.sending) return { signal: "wait", cue: "You played", big: inFigures(game.sending.move), sub: game.sending.trouble ? "The connection dropped. Sending it again." : "Sending it.", actions: offers };
  if (game.myTurn) {
    const late = game.firstMoveBy === null ? "" : "Lichess cancels the game if the first move takes too long.";
    const lastSan = game.last ? `${cap(them)} played ${game.last.san}.` : "";
    return { signal: "yours", cue: lastSan, big: inWords("words", "Your move"), sub: play.problem || drop || late, actions: offers };
  }
  return { signal: "wait", cue: game.last ? "You played" : "", big: game.last ? inFigures(game.last) : inWords("words", "Get ready"), sub: drop || `Waiting for ${them}.`, actions: offers };
};

const act = (promise) => promise.catch((error) => { play.problem = lichess.explain(error); draw(); });

let drawn = "";
const draw = () => {
  if (!game || screen() !== "game") return;
  const now = signalNow();
  const wrong = play.trouble?.squares ?? [];
  const key = JSON.stringify([now, wrong, play.picked, play.typed?.uci, play.todo === null, game.shown.fen, game.ready]) + (now.actions ?? []).map(([label]) => label).join();
  if (key !== drawn) {
    drawn = key;
    document.body.dataset.signal = now.signal;
    $("signal").dataset.acts = now.actions?.length ? "yes" : "no";
    setText($("cue"), now.cue);
    setText($("sub"), now.sub);
    const { kind, text, symbol, becomes } = now.big;
    $("big").dataset.kind = kind;
    $("big").dataset.long = text.length + (becomes ? 2 : 0) > (kind === "move" ? 4 : 16) ? "yes" : "no";
    $("big").innerHTML = symbol ? pieceSvg(symbol) : "";
    $("big").append(make("span", { className: "word", textContent: text }));
    if (becomes) $("big").insertAdjacentHTML("beforeend", pieceSvg(pieceColor(symbol) === "white" ? becomes.toUpperCase() : becomes));
    $("actions").replaceChildren(...(now.actions ?? []).map(([label, run, main]) => make("button", { type: "button", className: main ? "go" : "", textContent: label, onclick: run })));
    if (game.ready) {
      // Until the opponent's move is made on the real board, the screen shows it still to be made
      const pendingMove = play.todo !== null;
      view.setPosition(pendingMove ? play.before : placementOf(game.shown.fen));
      const last = game.sending?.move ?? game.last;
      const legal = play.picked === null ? [] : referee.candidates.filter(({ uci }) => uci.startsWith(squareName(play.picked))).map(({ uci }) => squareIndex(uci.slice(2, 4)));
      const pending = pendingMove ? moveArrows(play.todo.move) : [];
      view.setMarks({
        last: last && !pendingMove ? [squareIndex(last.from), squareIndex(last.to)] : [],
        arrows: play.typed ? moveArrows(play.typed) : play.picked === null ? pending : [],
        wrong, picked: play.picked, targets: [...new Set(legal)],
      });
      const seat = (id, player) => setText($(id), [player.title, player.name, player.rating && `(${player.rating}${player.provisional ? "?" : ""})`].filter(Boolean).join(" "));
      seat("them-name", game.opponent);
      seat("me-name", game.myself);
    }
  }
  drawClocks();
};

const clockText = (ms) => {
  const seconds = Math.ceil(ms / 1000);
  const two = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
};
const drawClocks = () => {
  if (!game?.ready) return;
  const theirs = game.color === "white" ? "black" : "white";
  for (const [id, color] of [["me-clock", game.color], ["them-clock", theirs]]) {
    const node = $(id);
    const left = game.left(color);
    const text = left === null ? "" : clockText(left);
    if (node.dataset.text !== text) {
      node.dataset.text = text;
      // Each digit has a fixed width, so the clock doesn't jitter
      node.replaceChildren(...[...text].map((c) => (c === ":" ? c : make("i", { textContent: c }))));
    }
    node.dataset.on = !game.over && game.turn === color && game.sending === null ? "yes" : "no";
    node.dataset.low = left !== null && left < 30000 && !game.over ? "yes" : "no";
  }
  const mine = game.left(game.color);
  if (mine === null || game.over || game.turn !== game.color) return;
  for (const [limit, words] of [[60000, "One minute left."], [20000, "Twenty seconds."]]) {
    if (mine < limit && mine > limit - 5000 && !play.warned.has(limit)) { play.warned.add(limit); voice.say(words, { now: true }); }
  }
};
setInterval(() => { if (screen() === "game") draw(); }, 250);

const leaveGame = () => {
  game?.stop();
  game = null;
  drawn = "";
  voice.quiet();
  eyes.rest();
  referee.forget();
  openTable();
};

/* Buttons */

const leaveAccount = async (problem = "") => {
  events?.stop();
  eyes.closeCamera();
  await lichess.signOut();
  show("welcome");
  if (problem) setText($("welcome-note"), problem);
};

let resigning = -Infinity; // when Resign was first tapped
$("menu").addEventListener("close", () => {
  const { returnValue } = $("menu");
  if (!game) return;
  const early = game.ucis.length < 2;
  const run = {
    draw: () => act(lichess.answerDraw(game.id, true)),
    takeback: () => act(lichess.answerTakeback(game.id, true)),
    resign: () => act(early ? lichess.abort(game.id) : lichess.resign(game.id)),
    voice: () => { voice.on = !voice.on; keep({ voice: voice.on }); voice.on ? voice.say("Voice on.") : voice.quiet(); },
    echo: () => { keep({ echo: !prefs.echo }); voice.say(prefs.echo ? "I’ll say your moves too." : "I’ll only say your opponent’s moves."); },
    flip: () => openCamera(prefs.facing === "user" ? "environment" : "user"),
    leave: leaveGame,
  }[returnValue];
  run?.();
  draw();
});
$("menu-resign").addEventListener("click", (event) => {
  // Resigning asks twice
  if (game.ucis.length < 2 || performance.now() - resigning < 5000) return;
  event.preventDefault();
  resigning = performance.now();
  event.currentTarget.textContent = "Really resign? Tap again";
});
$("more").addEventListener("click", () => {
  resigning = -Infinity;
  $("menu").returnValue = "";
  setText($("menu-resign"), game.ucis.length < 2 ? "Cancel the game" : "Resign");
  setText($("menu-draw"), game.draw === "them" ? "Accept the draw" : "Offer a draw");
  setText($("menu-voice"), voice.on ? "Turn the voice off" : "Turn the voice on");
  setText($("menu-echo"), prefs.echo ? "Only say my opponent’s moves" : "Say my moves too");
  $("menu-echo").hidden = !voice.on;
  for (const id of ["menu-draw", "menu-takeback", "menu-resign"]) $(id).disabled = !game.ready || game.over;
  $("menu-takeback").disabled ||= !game.ucis.some((_, i) => (i % 2 === 0) === (game.color === "white"));
  $("menu").showModal();
});
$("again").addEventListener("click", () => {
  voice.unlock();
  const their = play?.todo?.move ?? (game?.last && game.last.color !== game.color ? game.last : null);
  if (their) voice.say(moveInWords(their, true), { now: true });
  else if (game?.last) voice.say(`You played ${moveInWords(game.last)}.`, { now: true });
  else voice.say(game?.color === "white" ? "Your move." : "Waiting for the first move.", { now: true });
});
$("signin").addEventListener("click", () => { $("signin").disabled = true; lichess.signIn().catch((error) => { $("signin").disabled = false; setText($("welcome-note"), error.message); }); });
$("signout").addEventListener("click", () => leaveAccount());
$("camera-on").addEventListener("click", () => openCamera());
$("flip").addEventListener("click", () => openCamera(prefs.facing === "user" ? "environment" : "user"));
$("lens").addEventListener("change", (event) => openCamera(prefs.facing, event.target.value));
$("cancel").addEventListener("click", () => stopPairing());

/* The new-game form */

const radios = (group, options) => options.map(({ id, label = id, name = label }) => {
  const input = make("input", { type: "radio", name: group, value: id, ariaLabel: name });
  return make("label", {}, input, make("span", { textContent: label }));
});
$("levels").append(...radios("level", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: String(n) }))));
$("times").append(...radios("time", TIMES));
const form = $("new");
const drawForm = () => {
  for (const name of ["rival", "level", "time", "color"]) form.elements[name].value = String(prefs[name]);
  form.elements.friend.value = prefs.friend;
  form.elements.rated.checked = prefs.rated;
  $("row-level").hidden = prefs.rival !== "computer";
  $("row-friend").hidden = prefs.rival !== "friend";
  $("row-rated").hidden = prefs.rival === "computer";
  for (const input of form.elements.time) input.closest("label").hidden = prefs.rival === "anyone" && !TIMES_WITH_STRANGERS.includes(input.value);
};
form.addEventListener("input", () => {
  const data = new FormData(form);
  keep({ rival: data.get("rival"), level: Number(data.get("level") ?? prefs.level), time: data.get("time") ?? prefs.time, color: data.get("color"), friend: data.get("friend") ?? "", rated: data.get("rated") === "on" });
  if (prefs.rival === "anyone" && !TIMES_WITH_STRANGERS.includes(prefs.time)) keep({ time: "15+10" });
  drawForm();
});
form.addEventListener("submit", (event) => { event.preventDefault(); startGame(); });

// A phone call or another app stops the camera; pick it up again on the way back
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  stayAwake();
  if (eyes.stream === null) return;
  if (eyes.stream.getVideoTracks()[0]?.readyState === "ended") openCamera();
  else eyes.video.play().catch(() => {});
});

// Lets the tests look inside. They set woodpusherTest before the page loads, on this machine only.
if (globalThis.woodpusherTest) globalThis.woodpusherTest.peek = () => ({ game, play, referee, scene });

/* Start */

const EXAMPLE = placementOf("r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4");
const drawScenes = () => {
  const { clientWidth: w, clientHeight: h } = $("hero");
  if (w && h) $("hero").innerHTML = drawScene({ placement: EXAMPLE, width: w, height: h, turn: -26, zoom: 1.12, shiftY: h * 0.03, arrow: [squareIndex("g8"), squareIndex("f6")] });
  const cover = $("view");
  if (cover.clientWidth) cover.innerHTML = drawScene({ placement: START, width: cover.clientWidth, height: cover.clientHeight, turn: -90, up: 9.5, back: 10, zoom: 1.0, shiftY: cover.clientHeight * 0.02 });
};
new ResizeObserver(drawScenes).observe(document.body);

drawForm();
let problem = "";
try { await lichess.finishSignIn(); } catch (error) { problem = error instanceof lichess.LichessError || error instanceof TypeError ? lichess.explain(error) : error.message; }
if (lichess.me()) openTable();
else {
  show("welcome");
  if (problem) setText($("welcome-note"), problem);
}
drawScenes();
