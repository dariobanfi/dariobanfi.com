// Ties it together: the three screens, what the camera sees, what Lichess says, and what the player hears.
import * as lichess from "./lichess.js";
import { LiveGame, outcomeOf } from "./game.js";
import { Eyes } from "./eyes.js";
import { SPEAKERS, Voice } from "./voice.js";
import { fixesFor, framingOf, isTurned, lightness } from "./checks.js";
import { pick, sayBelongs, sayChat, sayMove, sayName, sayOutcome, sayPieceFrom, sayPlaces, sayTime, sayTo } from "./lines.js";
import { Ears } from "./ears.js";
import { COMMANDS, PROMOTIONS, understand, VOCABULARY } from "./talk.js";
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
const prefs = { rival: "computer", level: 3, time: "15+10", color: "white", rated: false, friend: "", facing: "environment", voice: true, echo: false, chat: true, tick: true, speaker: SPEAKERS[0], camera: false, talk: null, tip: true }; // `camera`, `talk`: on last time, so on again next time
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

// Phones can cut the sound off. The next tap anywhere brings it back.
const drawSound = () => {
  $("unmute").hidden = !voice.blocked;
  setText($("unmute"), voice.unlocked ? "The sound was cut off. Tap to get it back" : "Tap to turn the sound on");
  document.body.dataset.voice = voice.on ? "on" : "off";
  setText($("again"), voice.on ? "Repeat" : "Voice on");
};
for (const type of ["blocked", "heard"]) voice.addEventListener(type, drawSound);
document.addEventListener("click", () => {
  if (!voice.unlocked) voice.unlock();
  voice.revive();
  ears.wake();
}, true);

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

const openCamera = async (facing = prefs.facing, deviceId, tapped = true) => {
  if (tapped) voice.unlock();
  $("camera-on").disabled = true;
  // Those who talked to it before (or saw the words, before this was remembered) want it listening from the start
  const both = (prefs.talk ?? prefs.knowsWords ?? false) && ears.state === "off";
  try {
    let sound = null;
    try { sound = await eyes.openCamera(facing, deviceId, both); } catch (error) {
      if (!both) throw error;
      await eyes.openCamera(facing, deviceId); // the microphone may be what's missing
    }
    if (sound) ears.start(sound).catch((error) => console.error(error));
    keep({ facing, camera: true });
    navigator.storage?.persist?.().catch(() => {}); // asks the phone not to clear the downloads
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
    if (error?.name === "NotAllowedError") keep({ camera: false }); // a no isn't asked again without a tap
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
const setup = { found: false, wrong: [], turned: false, turnedAt: 0, greeted: false, cautioned: false, readySince: 0, angle: null, told: "", insist: "" };
const ongoing = new Map(); // games already on, by id
const invites = new Map(); // challenges from others, by id
let events = null;
let pairing = null; // waiting for an opponent: { text, controller }

let lastLook = null; // the picture as last looked at, and which part of what the camera sees it is
const lookAtScene = (corners, now, shows) => {
  const area = scene.place(corners);
  lastLook = { area, picture: eyes.picture(area) };
  return scene.look(lastLook.picture, now, shows, { width: eyes.video.videoWidth, height: eyes.video.videoHeight });
};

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
  if (health.kind && health.kind !== "tooLow") return [TROUBLES[health.kind].text, "no"];
  if (!setup.found) return ["Looking for your board. Fit all 64 squares in the picture.", ""];
  // Too low, and tall pieces hide the squares behind them
  if (setup.angle < LOWEST) return [`Board found, but pieces hide each other: the camera angle is only about ${Math.round(setup.angle / 5) * 5}°. Raise the phone, up to about 45°.`, "no"];
  if (setup.turned) return ["The board is turned the wrong way. White needs a light square in the right-hand corner.", "no"];
  if (setup.wrong.length === 0) return [`Board found, all 32 pieces there. Check king and queen yourself. ${angleText()}`, "yes"];
  if (ongoing.size > 0) return ["Board found. Continue your game, or set the pieces up for a new one.", ""];
  const swaps = fixesFor(setup.wrong).filter(({ kind }) => kind === "swapped");
  if (swaps.length > 0) {
    const [{ squares: [a, b], symbols }] = swaps;
    return [`Swapped: ${nameOf(symbols[0])} and ${pieceName(symbols[1])} on ${squareName(a)} and ${squareName(b)}.`, "no"];
  }
  const missing = setup.wrong.filter(({ wanted }) => wanted !== null);
  if (missing.length > 0) return [`Board found. Still to place: ${list(missing.map(({ wanted, square }) => `${nameOf(wanted)} on ${squareName(square)}`), 2)}.`, "no"];
  return [`Board found. Clear ${list(setup.wrong.map(({ square }) => squareName(square)), 3)} to start.`, "no"];
};

const drawStatus = () => {
  const [text, ok] = setupText();
  setText($("status"), text);
  $("status").dataset.ok = ok;
  $("start").disabled = eyes.stream === null || !modelReady;
  if (setup.insist && setup.insist !== setupTrouble()?.key) setup.insist = "";
  setText($("start"), setup.insist ? "Play anyway" : "Play");
};

// What to say about pieces that aren't where they belong, the first two
const sayFixes = (wrong) => fixesFor(wrong).slice(0, 2).flatMap((fix) => {
  if (fix.kind === "swapped") return [pick("swapped"), ...sayPlaces(fix.squares.map(squareName))];
  return fix.kind === "belongs" ? sayBelongs(pieceName(fix.symbol), squareName(fix.square)) : [pick("tooMany"), ...sayPlaces([squareName(fix.square)])];
});
// What keeps a new game from starting well, or null: { key, say }
const setupTrouble = () => {
  if (health.kind) return { key: health.kind, say: [pick(health.kind)] };
  if (!setup.found) return { key: "noBoard", say: [pick("noBoard")] };
  if (setup.turned) return { key: "turned", say: [pick("turned")] };
  if (setup.wrong.length > 0) return { key: `wrong ${setup.wrong.map(({ square }) => square)}`, say: [pick("setupWrong"), ...(setup.wrong.length <= 10 ? sayFixes(setup.wrong) : [])] };
  return null;
};
// Starts a new game, unless something looks wrong. Asked a second time, it starts anyway.
const tryStart = () => {
  const trouble = setupTrouble();
  if (trouble === null || setup.insist === trouble.key) {
    setup.insist = "";
    return startGame();
  }
  setup.insist = trouble.key;
  voice.unlock();
  voice.trouble();
  voice.say(trouble.say, { now: true });
  drawStatus();
  $("status").scrollIntoView({ block: "nearest" });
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
  health.frame = frameOf(corners);
  setup.angle = setup.found ? setup.angle + 0.15 * (angle - setup.angle) : angle;
  setup.found = true;
  const still = watcher.stillFor(now) > 900;
  setup.wrong = watcher.differences(START);
  if (still && now - setup.turnedAt > 1500) {
    setup.turnedAt = now;
    const light = setup.wrong.length < 6 ? lightness(lastLook.picture, lastLook.area, corners, (s) => START[s] === null) : null;
    setup.turned = (light !== null && light < -40) || (setup.wrong.length > 8 && isTurned(START, (s, symbol) => watcher.side(s, symbol)));
  }
  if (setup.wrong.length > 0 || setup.turned) setup.readySince = 0;
  else if (setup.readySince === 0) setup.readySince = now;
  else if (!setup.greeted && now - setup.readySince > 900) {
    setup.greeted = true;
    setup.told = "";
    voice.knock();
    voice.say([pick(setup.cautioned ? "ready" : "readyCheck")]);
    setup.cautioned = true;
  }
  // Says what's wrong once the player seems done with setting up, not while the pieces are still coming
  const trouble = (setup.wrong.length > 0 && setup.wrong.length <= 6) || setup.turned ? setupTrouble() : null;
  if (trouble && !health.kind && ongoing.size === 0 && pairing === null && watcher.stillFor(now) > 4000 && setup.told !== trouble.key) {
    setup.told = trouble.key;
    setup.greeted = false; // so that it also says when it's right
    voice.trouble();
    voice.say(trouble.say);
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
  drawTip();
  // It was on last time: on again, without a tap
  if (prefs.camera && eyes.stream === null) openCamera(undefined, undefined, false);
};

// How to stop the phone from asking about the camera on every visit. Only shown to those it keeps asking.
const drawTip = async () => {
  const returning = prefs.camera && prefs.tip;
  $("tip").hidden = true;
  if (!returning) return;
  const answers = await Promise.all(["camera", "microphone"].map((name) => navigator.permissions?.query({ name }).then(({ state }) => state, () => "unknown") ?? "unknown"));
  const alone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  if (answers[0] === "granted" && (answers[1] === "granted" || !prefs.talk) && !alone) return;
  setText($("tip-text"), alone ? "The iPhone asks about the camera every time in Home Screen apps. Opened in Safari, this page can be allowed for good." : "Tired of being asked about the camera? In Safari, open the page menu next to the address, then Website Settings, and set Camera and Microphone to Allow.");
  $("tip").hidden = false;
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
  spent: { theirs: [], mine: [] }, // how long each of the opponent's moves took to make on the board, and each own move after that, in ms
  turnAt: null, // when the player could start on their own move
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
    if (play.turnAt !== null) play.spent.mine.push(performance.now() - play.turnAt);
    play.turnAt = null;
    voice.tick(null);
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
  Object.assign(health, { offlineAt: 0, offlineTold: false });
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
  if ((left === null || left > 60000) && Math.random() < 0.7) voice.say([pick(key)], { chat: true }); // gives way to a move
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
    voice.say([pick("lost"), sayPieceFrom(pieceName(trouble.piece), squareName(squares[0])), pick("tapSquare")]);
  } else if (kind === "theirs") voice.say([pick("notQuite"), ...sayMove(play.todo.move, true)]);
  else if (kind === "illegal") voice.say([sayPieceFrom(pieceName(trouble.piece), squareName(trouble.from)), sayTo(squareName(trouble.to)), pick("illegal"), ...(game.board.position.isCheck() ? [pick("inCheck")] : [])]);
  else voice.say([pick("look"), ...sayPlaces(squares.slice(0, 2).map(squareName))]);
};

const readGame = ({ now, good, corners, update }) => {
  if (!good) {
    if (now - eyes.goodAt > 5000 && now - eyes.startedAt > 6000 && !play.blind) {
      play.blind = true;
      drawLines(null);
      if (!game.over) { voice.trouble(); voice.say([pick(tooDark() ? "tooDark" : "blind")]); health.toldAt = now; }
    }
    return;
  }
  if (play.blind) {
    play.blind = false;
    if (!game.over) voice.say([pick("seen")]);
  }
  health.frame = frameOf(corners);
  const moving = lookAtScene(corners, now, referee.shows);
  if (!game.ready) return;
  const seen = referee.read({ update, moving, now });
  drawLines(corners, play.trouble?.squares);
  if (game.over) { play.trouble = null; return; }
  if (seen === "matches") {
    if (play.todo) {
      play.spent.theirs.push(now - play.todo.at);
      play.turnAt = now;
    }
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

/* Is everything working? */

const TROUBLES = {
  cameraOff: { short: "Camera off", text: "The camera is off." },
  frozen: { short: "Restarting", text: "The camera stopped. Starting it again." },
  tooDark: { short: "Too dark", text: "It’s too dark to see the pieces. Turn on a light." },
  noBoard: { short: "No board", text: "Can’t find the board. Fit all 64 squares in the picture." },
  cutOff: { short: "Cut off", text: "The board is cut off. Move the phone back a little." },
  tooLow: { short: "Too low", text: "The phone is too low, so pieces hide each other. Raise it, up to about 45°." },
  tooFar: { short: "Too far", text: "The board looks very small. Bring the phone closer." },
};
const health = { kind: null, since: 0, toldAt: -Infinity, told: 0, frame: null, readyAt: null, restarts: 0, offlineAt: 0, offlineTold: false };
const tooDark = () => { const light = eyes.brightness(); return light !== null && light < 24; };

// What keeps the camera from seeing the board properly, or null
const pictureTrouble = (now) => {
  if (eyes.stream === null) return "cameraOff";
  if (!modelReady) return null;
  health.readyAt ??= now;
  if (now - Math.max(health.readyAt, eyes.startedAt) < 6000) return null;
  if (!eyes.flowing) return "frozen";
  if (now - eyes.goodAt > 4500) return tooDark() ? "tooDark" : "noBoard";
  return health.frame;
};
const frameOf = (corners) => framingOf({ corners, width: eyes.video.videoWidth, height: eyes.video.videoHeight, angle: steepnessOf(corners), lowest: LOWEST });

// Once a second: looks for trouble, and tells the player when it lasts, not more than three times for the same thing
const checkUp = () => {
  const now = performance.now(), inGame = screen() === "game" && game?.ready && !game.over;
  if (document.visibilityState !== "visible" || (!inGame && screen() !== "table")) return;
  const kind = pictureTrouble(now);
  if (kind !== health.kind) Object.assign(health, { kind, since: now, told: 0 });
  if (kind === "frozen" && now - (health.restartAt ?? -Infinity) > 12000) {
    health.restartAt = now;
    if (health.restarts++ < 3) voice.say([pick("frozen")]);
    openCamera();
  } else if (kind && kind !== "frozen" && (inGame || (kind !== "cameraOff" && pairing === null && ongoing.size === 0))) {
    // In a game, a board out of sight is announced by readGame first
    const wait = kind === "cameraOff" ? 2500 : inGame ? 6000 : 3500;
    if (now - health.since > wait && health.told < 3 && now - health.toldAt > (health.told === 0 ? 8000 : 30000)) {
      Object.assign(health, { told: health.told + 1, toldAt: now });
      voice.trouble();
      voice.say([pick(kind)]);
    }
  }
  if (inGame) {
    if (game.connected) {
      if (health.offlineTold) voice.say([pick("online")]);
      Object.assign(health, { offlineAt: 0, offlineTold: false });
    } else {
      health.offlineAt ||= now;
      if (!health.offlineTold && now - health.offlineAt > 5000) { health.offlineTold = true; voice.trouble(); voice.say([pick("offline")]); }
    }
  }
  drawHealth();
  if (screen() === "table") drawStatus();
};
setInterval(checkUp, 1000);

const drawHealth = () => {
  const wrong = health.kind ? TROUBLES[health.kind].short : play?.blind ? "No board" : game && !game.connected ? "Offline" : null;
  const waiting = !wrong && (!modelReady || eyes.goodAt === 0);
  setText($("health"), wrong ?? (waiting ? "Starting" : play?.trouble ? "Doesn’t match" : "Sees board"));
  $("health").dataset.ok = wrong || (!waiting && play?.trouble) ? "no" : waiting ? "wait" : "yes";
};

// Asked whether all is well
const sayStatus = () => {
  if (screen() === "table") return voice.say(setupTrouble()?.say ?? [pick("ready")], { now: true });
  if (health.kind) return voice.say([pick(health.kind)], { now: true });
  if (play.blind) return voice.say([pick("blind")], { now: true });
  if (!game.connected) return voice.say([pick("offline")], { now: true });
  if (play.trouble) return voice.say([pick("look"), ...sayPlaces(play.trouble.squares.slice(0, 2).map(squareName))], { now: true });
  if (play.todo) return voice.say([pick("reminder"), ...sayMove(play.todo.move, true)], { now: true });
  voice.say([pick("allGood")], { now: true });
};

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
    return { signal: "over", cue: "", big: inWords("words", title), sub: `${detail}${spentText()}`, actions: [["New game", leaveGame, true], ["Open on Lichess", () => { window.open(lichess.gameUrl(game.id, game.color), "_blank", "noopener"); }]] };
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
// Where the player's time went, on average: making the opponent's moves on the board is on their clock too
const spentText = () => {
  const { theirs, mine } = play.spent;
  if (theirs.length < 5 || mine.length < 5 || game.left(game.color) === null) return "";
  const middle = (list) => { const s = list.toSorted((a, b) => a - b); return Math.max(1, Math.round(s[s.length >> 1] / 1000)); };
  return ` Your usual turn: ${middle(theirs)} s to make their move, ${middle(mine)} s for yours.`;
};
const WARNINGS = [[10000, "ten"], [30000, "thirty"], [60000, "minute"]];
const drawClocks = () => {
  if (!game?.ready) return voice.tick(null);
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
  const mine = game.left(game.color), live = mine !== null && !game.over;
  // The lower the time, the more it's in the way
  const rush = live ? WARNINGS.find(([limit]) => mine < limit) : undefined;
  document.body.dataset.rush = rush ? rush[0] / 1000 : "";
  voice.pace = !live ? 1 : rush ? 1.3 : 1.1;
  const running = live && game.turn === game.color && game.sending === null;
  voice.tick(running && rush && prefs.tick && document.visibilityState === "visible" ? mine : null);
  if (!live) return;
  // Increments can bring the time back up. Well above a limit, its warning counts anew.
  for (const [limit] of WARNINGS) if (mine > limit + 10000) play.warned.delete(limit);
  if (!running || !rush || play.warned.has(rush[0])) return;
  for (const [limit] of WARNINGS) if (limit >= rush[0]) play.warned.add(limit);
  // After the opponent's move if that is being said, but before anything else
  voice.say([pick(rush[1])]);
};
setInterval(() => { if (screen() === "game") draw(); }, 250);

const leaveGame = () => {
  voice.tick(null);
  document.body.dataset.rush = "";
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
const reply = (...keys) => voice.say(keys.map(pick));
// Asks before doing something that can't be undone
const askFirst = (key, run) => {
  reply(key);
  wonder(run, () => reply("never"));
};

const showWords = () => { if (!document.querySelector("dialog[open]")) $("words").showModal(); };

const hear = (text) => {
  const said = understand(text);
  const inGame = screen() === "game" && game !== null;
  if (said === null || (!inGame && screen() !== "table")) return;
  if (wondered && performance.now() - wondered.at > 30000) wondered = null;
  if (PROMOTIONS.includes(said)) return play?.choosing && inGame ? play.choose?.(said) : undefined;
  if ($("words").open) $("words").close();
  // Asking for something to be said ends the quiet
  if (!voice.on && ["repeat", "time", "status", "help"].includes(said)) { voice.on = true; drawSound(); }
  const mine = game, on = inGame && mine.ready && !mine.over;
  const answer = (yes) => {
    const question = wondered;
    wondered = null;
    if (question) return yes ? question.yes() : question.no();
    if (!inGame || !play.typed || !mine.myTurn) return;
    if (yes) sendTyped();
    else if (play.typed === play.prompted?.typed) notThat();
    else play.typed = null;
  };
  ({
    yes: () => answer(true),
    no: () => answer(false),
    // The same as pressing Play
    play: () => {
      if (on || pairing !== null) return reply("cantNow");
      if (inGame) return mine.over ? leaveGame() : undefined;
      if ($("start").disabled) return reply("setUpFirst");
      if (prefs.rival === "friend") return reply("tapPlay"); // it would write to somebody
      if (prefs.rival === "anyone") return askFirst("askStranger", () => { if (screen() === "table" && pairing === null) tryStart(); });
      if (setupTrouble() === null || setup.insist === setupTrouble().key) reply("starting");
      tryStart();
    },
    repeat: () => (inGame ? sayAgain() : sayStatus()),
    time: () => {
      const left = on ? mine.left(mine.color) : undefined;
      if (left === undefined) reply("cantNow");
      else if (left === null) reply("noClock");
      else voice.say(sayTime(left));
    },
    status: () => sayStatus(),
    draw: () => {
      if (!on) return reply("cantNow");
      if (mine.draw === "them") return offer("drawOffered", () => game === mine && mine.draw === "them", (yes) => act(lichess.answerDraw(mine.id, yes)));
      askFirst("askDraw", () => { if (game === mine && !mine.over) { act(lichess.answerDraw(mine.id, true)); reply("drawSent"); } });
    },
    undo: () => {
      if (!on || !mine.ucis.some((_, i) => (i % 2 === 0) === (mine.color === "white"))) return reply("cantNow");
      askFirst("askTakeback", () => { if (game === mine && !mine.over) { act(lichess.answerTakeback(mine.id, true)); reply("takebackSent"); } });
    },
    resign: () => {
      if (!on) return reply("cantNow");
      askFirst("askResign", () => { if (game === mine && !mine.over) act(mine.ucis.length < 2 ? lichess.abort(mine.id) : lichess.resign(mine.id)); });
    },
    // For now only: misheard, it shouldn't leave the next game silent
    quiet: () => { reply("quiet"); setTimeout(() => { voice.on = false; drawSound(); }, 100); },
    help: () => { showWords(); reply("help"); },
  })[said]();
  draw();
};

let heardText = "", heardTimer;
const drawEars = () => {
  const { state } = ears;
  for (const id of ["talk", "talk-table"]) $(id).setAttribute("aria-pressed", String(state !== "off"));
  document.body.dataset.ears = state;
  setText($("talk"), state === "off" ? "Talk" : state === "starting" ? "Loading" : heardText || "Listening");
  setText($("talk-table"), state === "off" ? "Talk to it" : state === "starting" ? (ears.fresh ? "Downloading 28 MB, just this once" : "Getting ready to listen") : heardText || "Listening. Say “play” or “help”");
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
  if (ears.state !== "off") {
    keep({ talk: false });
    return ears.stop();
  }
  try {
    await ears.start();
    if (ears.state !== "on") return;
    keep({ talk: true });
    reply("listening");
    // The first time, show what can be said
    if (!prefs.knowsWords) { keep({ knowsWords: true }); showWords(); }
  } catch (error) {
    console.error(error);
    const text = error?.name === "NotAllowedError" ? "The microphone is blocked for this page. Allow it in your browser’s settings for this site." : "Listening didn’t start. Check your connection and try again.";
    if (screen() === "game" && play) { play.problem = text; draw(); } else { fault = text; drawStatus(); setTimeout(() => { if (fault === text) { fault = ""; drawStatus(); } }, 8000); }
  }
};
$("talk").addEventListener("click", toggleEars);
$("talk-table").addEventListener("click", toggleEars);
$("words-list").append(...COMMANDS.flatMap(({ word, does }) => [make("dt", { textContent: word }), make("dd", { textContent: does })]), make("dt", { textContent: "yes / no" }), make("dd", { textContent: "Answer when it asks you something" }));
$("show-words").addEventListener("click", showWords);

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
    voice: () => { voice.on = !voice.on; keep({ voice: voice.on }); voice.on ? voice.say([pick("hello")]) : voice.quiet(); drawSound(); },
    status: sayStatus,
    speaker: otherVoice,
    words: showWords,
    chat: () => { keep({ chat: !prefs.chat }); voice.say([pick(prefs.chat ? "chatOn" : "chatOff")]); },
    tick: () => { keep({ tick: !prefs.tick }); },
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
  setText($("menu-tick"), prefs.tick ? "Don’t tick in the last minute" : "Tick in the last minute");
  setText($("menu-echo"), prefs.echo ? "Only say my opponent’s moves" : "Say my moves too");
  setText($("menu-chat"), prefs.chat ? "Don’t read the chat" : "Read the chat");
  $("menu-tick").hidden = $("menu-chat").hidden = $("menu-echo").hidden = $("menu-speaker").hidden = !voice.on;
  for (const id of ["menu-draw", "menu-takeback", "menu-resign"]) $(id).disabled = !game.ready || game.over;
  $("menu-takeback").disabled ||= !game.ucis.some((_, i) => (i % 2 === 0) === (game.color === "white"));
  $("menu").showModal();
});
const sayAgain = () => {
  const their = play?.todo?.move ?? (game?.last && game.last.color !== game.color ? game.last : null);
  if (their) voice.say(sayMove(their, true), { now: true });
  else if (game?.last) voice.say([pick("youPlayed"), ...sayMove(game.last)], { now: true });
  else if (game) voice.say([pick(game.color)], { now: true });
};
$("again").addEventListener("click", () => {
  voice.unlock();
  if (!voice.on) { voice.on = true; keep({ voice: true }); drawSound(); }
  sayAgain();
});
const otherVoice = async () => {
  voice.unlock();
  voice.quiet();
  keep({ speaker: SPEAKERS[(SPEAKERS.indexOf(prefs.speaker) + 1) % SPEAKERS.length] });
  await loadVoice();
  voice.say([pick("hello")], { now: true });
};
$("speaker").addEventListener("click", otherVoice);
$("tip-done").addEventListener("click", () => { keep({ tip: false }); $("tip").hidden = true; });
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
form.addEventListener("submit", (event) => { event.preventDefault(); tryStart(); });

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

const drawScenes = () => {
  const cover = $("view");
  if (cover.clientWidth) cover.innerHTML = drawScene({ placement: START, width: cover.clientWidth, height: cover.clientHeight, turn: -90, up: 9.5, back: 10, zoom: 1.0, shiftY: cover.clientHeight * 0.02 });
};
new ResizeObserver(drawScenes).observe(document.body);

drawForm();
drawSound();
let problem = "";
try { await lichess.finishSignIn(); } catch (error) { problem = error instanceof lichess.LichessError || error instanceof TypeError ? lichess.explain(error) : error.message; }
if (lichess.me()) openTable();
else {
  show("welcome");
  if (problem) setText($("welcome-note"), problem);
}
drawScenes();
