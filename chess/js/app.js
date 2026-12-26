// Ties it together: the three screens, what the camera sees, what Lichess says, and what the player hears.
import * as lichess from "./lichess.js";
import { LiveGame, outcomeOf } from "./game.js";
import { Eyes } from "./eyes.js";
import { SPEAKERS, Voice } from "./voice.js";
import { pick, sayChat, sayMove, sayName, sayOutcome, sayOwner, sayPieceFrom, sayPlaces, sayTime, sayTo, sayWhose } from "./lines.js";
import { Ears } from "./ears.js";
import { understand, VOCABULARY } from "./talk.js";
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
const prefs = { rival: "computer", level: 3, time: "15+10", color: "white", rated: false, friend: "", facing: "environment", voice: true, echo: false, chat: true, speaker: SPEAKERS[0] };
try { Object.assign(prefs, JSON.parse(localStorage.getItem("woodpusher.prefs"))); } catch { /* first visit */ }
const keep = (changes) => {
  Object.assign(prefs, changes);
  try { localStorage.setItem("woodpusher.prefs", JSON.stringify(prefs)); } catch { /* private mode */ }
};

const voice = new Voice();
voice.on = prefs.voice;
const loadVoice = () => voice.use(SPEAKERS.includes(prefs.speaker) ? prefs.speaker : SPEAKERS[0]).catch((error) => console.error(error));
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
    voice.say([pick("ready")]);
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
    voice.say([...(challenge.challenger?.name ? [sayName(challenge.challenger.name), pick("wantsToPlay")] : [pick("invited")]), ...(ears.state === "on" ? [pick("yesOrNo")] : [])]);
    wonder(() => invites.has(challenge.id) && answer(challenge, true), () => invites.has(challenge.id) && answer(challenge, false));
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
  if (voice.speaker === null) loadVoice();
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
  choose: null, // and how to, by the piece’s name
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
    if (mine.over) return;
    if (mine.ucis.length < 2) voice.say(sayOpponent());
    if (mine.ucis.length === 0) voice.say([pick(mine.color)]);
    else if (mine.last.color !== mine.color) announce();
    else voice.say([pick("back"), pick("theirs")]);
  });
  on("moves", ({ fresh }) => {
    afterMove();
    if (mine.last.color !== mine.color) announce();
  });
  on("takeback", () => { afterMove({ first: true }); voice.say([pick("takenBack")]); });
  on("sending", ({ move }) => {
    afterMove();
    play.problem = "";
    voice.sent();
    if (prefs.echo) voice.say(sayMove(move));
    if (move.takenName === "queen") remark("tookQueen");
  });
  on("rejected", ({ move, error }) => {
    play.problem = `Lichess didn’t take ${move.san}. ${lichess.explain(error)}`;
    voice.trouble();
    voice.say([pick("refused")]);
    // It still stands on the board, and would only be sent again
    afterMove({ first: true });
  });
  on("refused", ({ error }) => { play.problem = lichess.explain(error); });
  on("offers", ({ draw: offered, takeback }) => {
    if (offered && mine.draw === "them") offer("drawOffered", () => mine.draw === "them", (yes) => act(lichess.answerDraw(mine.id, yes)));
    if (takeback && mine.takeback === "them") offer("takebackAsked", () => mine.takeback === "them", (yes) => act(lichess.answerTakeback(mine.id, yes)));
  });
  on("over", () => {
    wondered = null;
    voice.say(sayOutcome(outcomeOf(mine), mine.status));
  });
  on("chat", ({ text }) => { if (prefs.chat) voice.say(sayChat(text), { chat: true }); });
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
  voice.say(sayMove(game.last));
  if (game.last.takenName === "queen") remark("lostQueen");
  else if (game.last.promotion === "queen" && !game.last.mate) remark("newQueen");
};

const sendSeen = (uci) => {
  game.play(uci);
  draw();
};

const sayOpponent = () => (game.opponent.computer ? [pick("computer")] : [pick("against"), sayName(game.opponent.name)]);
// Something to say about a move that plainly mattered. Not when the clock is short, and not every time.
const remark = (key) => {
  const left = game.left(game.color);
  if ((left === null || left > 60000) && Math.random() < 0.7) voice.say([pick(key)]);
};
// The opponent offers something, which can be answered aloud
const offer = (key, still, reply) => {
  voice.say([pick(key), ...(ears.state === "on" ? [pick("yesOrNo")] : [])]);
  wonder(() => still() && reply(true), () => still() && reply(false));
};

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
    wondered = null;
    voice.say([pick("wasThat"), ...sayMove(play.typed), pick(ears.state === "on" ? "yesOrNo" : "tapSend")]);
  } else if (kind === "lost") {
    ask({ picked: squares[0] });
    voice.say([pick("lost"), sayPieceFrom(pieceName(trouble.piece), squareName(squares[0])), pick(ears.state === "on" ? "sayWhere" : "tapSquare")]);
  } else if (kind === "theirs") voice.say([pick("notQuite"), ...sayMove(play.todo.move, true)]);
  else if (kind === "illegal") voice.say([sayPieceFrom(pieceName(trouble.piece), squareName(trouble.from)), sayTo(squareName(trouble.to)), pick("illegal"), ...(game.board.position.isCheck() ? [pick("inCheck")] : [])]);
  else voice.say([pick("look"), ...sayPlaces(squares.slice(0, 2).map(squareName))]);
};

const readGame = ({ now, good, corners, update }) => {
  if (!good) {
    if (now - eyes.goodAt > 5000 && now - eyes.startedAt > 6000 && !play.blind) {
      play.blind = true;
      drawLines(null);
      if (!game.over) { voice.trouble(); voice.say([pick("blind")]); }
    }
    return;
  }
  if (play.blind) {
    play.blind = false;
    if (!game.over) voice.say([pick("seen")]);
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
      voice.say([pick("reminder"), ...sayMove(todo.move, true)]);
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
    play.choose = null;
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
  play.choose = (name) => finish(name === "knight" ? "n" : name[0]);
  dialog.oncancel = (event) => event.preventDefault();
  dialog.showModal();
  voice.say([pick(ears.state === "on" ? "promoteAloud" : "promote")]);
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
  const { uci, named } = play.typed; // `named`: the player said which piece the pawn becomes
  referee.vouch(uci);
  play.typed = play.picked = null;
  if (uci.length === 5 && !named) choosePiece(uci);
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
    return { signal: "yours", cue: lastSan, big: inWords("words", "Your move"), sub: play.problem || drop || written() || late, actions: offers };
  }
  return { signal: "wait", cue: game.last ? "You played" : "", big: game.last ? inFigures(game.last) : inWords("words", "Get ready"), sub: drop || written() || `Waiting for ${them}.`, actions: offers };
};

const written = () => (game.said && performance.now() - game.said.at < 25000 ? `${game.opponent.name}: “${game.said.text}”` : "");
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
  for (const [limit, key] of [[60000, "minute"], [20000, "twenty"]]) {
    if (mine < limit && mine > limit - 5000 && !play.warned.has(limit)) { play.warned.add(limit); voice.say([pick(key)], { now: true }); }
  }
};
setInterval(() => { if (screen() === "game") draw(); }, 250);

const leaveGame = () => {
  wondered = null;
  game?.stop();
  game = null;
  drawn = "";
  voice.quiet();
  eyes.rest();
  referee.forget();
  openTable();
};

/* Talking to it */

const ears = new Ears({ vocabulary: VOCABULARY, deaf: () => voice.speaking });

// A question the app has asked that isn't about a move: what to do on a yes and a no. It goes stale after a while.
let wondered = null;
const wonder = (yes, no = () => {}) => { wondered = { yes, no, at: performance.now() }; };
let choices = null; // the moves that fit what was said, when it was more than one
let puzzledAt = -Infinity;
let denied = null; // a spoken move the player said no to: { uci, at }

const piecesOf = (name, color) => placementOf(game.shown.fen).flatMap((symbol, square) => (symbol && pieceName(symbol) === name && pieceColor(symbol) === color ? [squareName(square)] : []));
const reply = (...keys) => voice.say(keys.map(pick));
// Asks before doing something that can't be undone
const askFirst = (key, run) => {
  reply(key);
  wonder(run, () => reply("never"));
};

const talkOver = (move) => {
  wondered = choices = null;
  Object.assign(play, { typed: move, picked: null, prompted: null });
  voice.say([...sayMove(move, move.ambiguous), pick("sendIt")]);
};
const hearMove = (fits, text) => {
  if (!game?.ready || game.over) return reply("cantNow");
  if (!game.myTurn) return reply("notYours");
  const ways = new Set(fits.map(({ from, to }) => from + to));
  if (ways.size === 0) return reply("noSuchMove");
  if (ways.size > 1) {
    choices = { fits, at: performance.now() };
    return reply("whichOne");
  }
  const named = fits.length === 1 && fits[0].promotion !== null && /promote|becomes/.test(text);
  talkOver({ ...fits[0], named });
};

const hear = (text) => {
  const now = performance.now();
  if (wondered && now - wondered.at > 30000) wondered = null;
  if (choices && now - choices.at > 30000) choices = null;
  const inGame = screen() === "game" && game !== null;
  if (!inGame && screen() !== "table") return;
  if (inGame && play.choosing) {
    const name = /\b(queen|rook|castle|bishop|knight|horse)\b/.exec(text)?.[1];
    return name && play.choose?.({ castle: "rook", horse: "knight" }[name] ?? name);
  }
  const asking = wondered !== null || (inGame && play.typed !== null);
  const moves = inGame && game.myTurn ? candidatesOf(game.board).map(({ uci }) => describeMove(game.board, uci)) : [];
  const from = inGame && play.picked !== null && game.myTurn ? squareName(play.picked) : null;
  // "The one on b1", "b"
  if (inGame && choices && game.myTurn) {
    const spot = /\b([a-h])(?: (one|two|three|four|five|six|seven|eight))?\b(?!.*\b[a-h]\b)/.exec(text);
    const rank = spot?.[2] && ["one", "two", "three", "four", "five", "six", "seven", "eight"].indexOf(spot[2]) + 1;
    const fits = spot ? choices.fits.filter((move) => move.from[0] === spot[1] && (!rank || move.from[1] === String(rank))) : [];
    if (new Set(fits.map((move) => move.from)).size === 1) return hearMove(fits, text);
  }
  let meant = understand(text, { moves, from, asking });
  // "E" and "A" are easily mixed up. Hearing the same move again after a no means it was the other one.
  if (meant?.kind === "move" && meant.fits.length === 1 && denied?.uci === meant.fits[0].uci && now - denied.at < 30000) {
    const other = understand(text.replace(/\b[ae]\b(?=[^ae]*$)/, (letter) => (letter === "a" ? "e" : "a")), { moves, from, asking });
    if (other?.kind === "move" && other.fits.length > 0) meant = other;
  }
  if (meant === null) return;
  const left = inGame && game.ready && !game.over;
  const mine = game;
  const run = {
    yes: () => {
      const question = wondered;
      wondered = null;
      if (question) question.yes();
      else if (inGame && play.typed && game.myTurn) sendTyped();
    },
    no: () => {
      const question = wondered;
      wondered = null;
      choices = null;
      if (question) return question.no();
      if (!inGame || !play.typed) return;
      if (play.typed === play.prompted?.typed) return notThat();
      denied = { uci: play.typed.uci, at: now };
      play.typed = null;
      reply("never");
    },
    move: () => (inGame ? hearMove(meant.fits, text) : reply("setUpFirst")),
    again: () => (inGame ? sayAgain() : reply("help")),
    turn: () => (left ? reply(game.turn === game.color ? "yours" : "theirs") : reply("cantNow")),
    time: () => {
      const ms = left ? game.left(meant.mine === (game.color === "white") ? "white" : "black") : undefined;
      if (ms === undefined) reply("cantNow");
      else if (ms === null) reply("noClock");
      else voice.say(sayTime(meant.mine, ms));
    },
    who: () => (inGame && game.ready ? voice.say(sayOpponent()) : reply("cantNow")),
    chat: () => (inGame && game.said ? voice.say(sayChat(game.said.text)) : reply("nothingSaid")),
    inCheck: () => (left ? reply(game.myTurn && game.board.position.isCheck() ? "inCheck" : "notInCheck") : reply("cantNow")),
    where: () => {
      if (!left) return reply("cantNow");
      const color = meant.mine === (game.color === "white") ? "white" : "black";
      const squares = piecesOf(meant.piece, color);
      if (squares.length === 0) reply("gone");
      else voice.say([sayOwner(meant.mine, meant.piece, squares.length > 1), ...sayPlaces(squares)]);
    },
    whatsOn: () => {
      if (!left) return reply("cantNow");
      const symbol = placementOf(game.shown.fen)[squareIndex(meant.square)];
      if (symbol) voice.say([sayWhose(pieceColor(symbol) === game.color, pieceName(symbol))]);
      else reply("emptySquare");
    },
    draw: () => {
      if (!left) return reply("cantNow");
      if (game.draw === "them") return run.acceptDraw();
      askFirst("askDraw", () => { if (game === mine && !mine.over) { act(lichess.answerDraw(mine.id, true)); reply("drawSent"); } });
    },
    acceptDraw: () => {
      if (!left || game.draw !== "them") return reply("cantNow");
      offer("drawOffered", () => game === mine && mine.draw === "them", (yes) => act(lichess.answerDraw(mine.id, yes)));
    },
    declineDraw: () => {
      if (!left || game.draw !== "them") return reply("never");
      act(lichess.answerDraw(game.id, false));
      reply("okay");
    },
    takeback: () => {
      if (!left || !game.ucis.some((_, i) => (i % 2 === 0) === (game.color === "white"))) return reply("cantNow");
      askFirst("askTakeback", () => { if (game === mine && !mine.over) { act(lichess.answerTakeback(mine.id, true)); reply("takebackSent"); } });
    },
    resign: () => {
      if (!left) return reply("cantNow");
      askFirst("askResign", () => { if (game === mine && !mine.over) act(mine.ucis.length < 2 ? lichess.abort(mine.id) : lichess.resign(mine.id)); });
    },
    boardRight: () => {
      if (!left || !play.trouble) return reply("okay");
      referee.trust([...play.trouble.squares, ...referee.wrong.map(({ square }) => square)]);
      play.trouble = null;
      unask();
      reply("okay");
    },
    flip: () => { openCamera(prefs.facing === "user" ? "environment" : "user"); },
    quiet: () => { reply("quiet"); setTimeout(() => { voice.on = false; keep({ voice: false }); }, 100); },
    stopListening: () => { reply("okay"); ears.stop(); },
    help: () => reply("help"),
    noHints: () => reply("noHints"),
    thanks: () => reply("welcome"),
    hello: () => reply("greeting"),
    continue: () => {
      const latest = [...ongoing.values()].sort((a, b) => Number(b.isMyTurn) - Number(a.isMyTurn))[0];
      if (inGame || !latest) return reply("cantNow");
      if (eyes.stream === null) openCamera();
      enter(latest.gameId);
    },
    start: () => {
      if (inGame ? !game.over : pairing !== null) return reply("cantNow");
      if (inGame) return leaveGame();
      const { rival, level, time, color } = meant;
      keep({ rival: rival ?? prefs.rival, level: level ?? prefs.level, time: TIMES.some(({ id }) => id === time) ? time : prefs.time, color: color ?? prefs.color });
      if (prefs.rival === "anyone" && !TIMES_WITH_STRANGERS.includes(prefs.time)) keep({ time: "15+10" });
      drawForm();
      if ($("start").disabled) return reply("setUpFirst");
      if (prefs.rival === "friend") return reply("tapPlay");
      if (prefs.rival === "anyone") return askFirst("askStranger", () => { if (screen() === "table" && pairing === null) startGame(); });
      reply("starting");
      startGame();
    },
    unclear: () => {
      // Once in a while only: it may not have been meant for the app at all
      if (now - puzzledAt < 12000) return;
      puzzledAt = now;
      reply("whatNow");
    },
  };
  run[meant.kind]?.();
  draw();
};

let heardText = "", heardTimer;
const drawEars = () => {
  const { state } = ears;
  for (const id of ["talk", "talk-table"]) $(id).setAttribute("aria-pressed", String(state !== "off"));
  document.body.dataset.ears = state;
  setText($("talk"), state === "off" ? "Talk" : state === "starting" ? "Loading" : heardText || "Listening");
  setText($("talk-table"), state === "off" ? "Talk to it" : state === "starting" ? "Loading, 28 MB the first time" : heardText || "Listening. Say “start” or “help”");
};
ears.addEventListener("state", drawEars);
ears.addEventListener("heard", ({ detail: { text } }) => {
  const words = text.replaceAll("[unk]", "").replace(/\s+/g, " ").trim();
  if (!words) return;
  heardText = `“${words}”`;
  clearTimeout(heardTimer);
  heardTimer = setTimeout(() => { heardText = ""; drawEars(); }, 3000);
  drawEars();
  hear(text);
});
const toggleEars = async () => {
  voice.unlock();
  if (ears.state !== "off") return ears.stop();
  try {
    await ears.start(voice.audio);
    if (ears.state === "on") reply("listening");
  } catch (error) {
    console.error(error);
    const text = error?.name === "NotAllowedError" ? "The microphone is blocked for this page. Allow it in your browser’s settings for this site." : "Listening didn’t start. Check your connection and try again.";
    if (screen() === "game" && play) { play.problem = text; draw(); } else { fault = text; drawStatus(); setTimeout(() => { if (fault === text) { fault = ""; drawStatus(); } }, 8000); }
  }
};
$("talk").addEventListener("click", toggleEars);
$("talk-table").addEventListener("click", toggleEars);

/* Buttons */

const leaveAccount = async (problem = "") => {
  events?.stop();
  eyes.closeCamera();
  ears.stop();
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
    voice: () => { voice.on = !voice.on; keep({ voice: voice.on }); voice.on ? voice.say([pick("hello")]) : voice.quiet(); },
    speaker: otherVoice,
    chat: () => { keep({ chat: !prefs.chat }); voice.say([pick(prefs.chat ? "chatOn" : "chatOff")]); },
    echo: () => { keep({ echo: !prefs.echo }); voice.say([pick(prefs.echo ? "echoOn" : "echoOff")]); },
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
  setText($("menu-chat"), prefs.chat ? "Don’t read the chat" : "Read the chat");
  $("menu-chat").hidden = $("menu-echo").hidden = $("menu-speaker").hidden = !voice.on;
  for (const id of ["menu-draw", "menu-takeback", "menu-resign"]) $(id).disabled = !game.ready || game.over;
  $("menu-takeback").disabled ||= !game.ucis.some((_, i) => (i % 2 === 0) === (game.color === "white"));
  $("menu").showModal();
});
const sayAgain = () => {
  const their = play?.todo?.move ?? (game?.last && game.last.color !== game.color ? game.last : null);
  if (their) voice.say(sayMove(their, true), { now: true });
  else if (game?.last) voice.say([pick("youPlayed"), ...sayMove(game.last)], { now: true });
  else voice.say([pick(game?.color ?? "whatNow")], { now: true });
};
$("again").addEventListener("click", () => { voice.unlock(); sayAgain(); });
const otherVoice = async () => {
  voice.unlock();
  voice.quiet();
  keep({ speaker: SPEAKERS[(SPEAKERS.indexOf(prefs.speaker) + 1) % SPEAKERS.length] });
  await loadVoice();
  voice.say([pick("hello")], { now: true });
};
$("speaker").addEventListener("click", otherVoice);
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
if (globalThis.woodpusherTest) globalThis.woodpusherTest.peek = () => ({ game, play, referee, scene, voice, ears });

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
