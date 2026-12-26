// Everything the app can say, as pieces that were recorded once and are played one after another. A piece not in `everyLine`
// has no recording, so new wording goes here first, and then the voices are recorded again.
const PIECES = ["pawn", "knight", "bishop", "rook", "queen", "king"];
const SQUARES = Array.from({ length: 64 }, (_, i) => "ABCDEFGH"[i % 8] + (Math.floor(i / 8) + 1));
const cap = (text) => text[0].toUpperCase() + text.slice(1);

// Several wordings of the same thing, so it doesn't sound like a machine. The first is the plainest.
export const LINES = {
  ready: ["I can see the board, and everyone’s in place.", "All thirty-two pieces, present and correct.", "Lovely, the board’s all set."],
  readyCheck: ["I see all thirty-two pieces. Just make sure the king and queen aren’t swapped, I can’t tell them apart."],
  white: ["You have white, so it’s your move.", "You’ve got white. Off you go."],
  black: ["You have black. Let’s see what they do.", "You’ve got black, so sit back for a second."],
  back: ["Welcome back."],
  yours: ["It’s your move.", "Your turn."],
  theirs: ["It’s their move.", "We’re waiting for them."],
  firstMove: ["Nobody has moved yet."],
  youPlayed: ["You played"],
  notQuite: ["Not quite.", "Almost."],
  reminder: ["Psst, don’t forget their move.", "Whenever you’re ready."],
  wasThat: ["Was that your move?", "Did I get that right?"],
  tapSend: ["If so, tap Send."],
  yesOrNo: ["Yes or no?"],
  lost: ["I lost sight of a piece."],
  tapSquare: ["Tap the square it’s on now."],
  illegal: ["isn’t a legal move."],
  inCheck: ["You’re in check."],
  look: ["Something looks off"],
  blind: ["I can’t see the whole board.", "I’ve lost sight of the board."],
  seen: ["There it is. I can see the board again."],
  takenBack: ["Move taken back. Put the pieces back where they were."],
  refused: ["Lichess didn’t take that move."],
  drawOffered: ["They’re offering a draw."],
  takebackAsked: ["They’d like to take a move back."],
  minute: ["One minute left. No pressure."],
  thirty: ["30 seconds."],
  ten: ["10 seconds."],
  promote: ["Which piece would you like? Tap it, or I’ll take a queen."],
  promoteAloud: ["Which piece would you like? I’ll take a queen if you don’t say."],
  invited: ["Somebody wants to play you."],
  echoOn: ["Okay, I’ll say your moves too."],
  echoOff: ["Okay, I’ll only say their moves."],
  hello: ["Hi, it’s me. I’ll be calling the moves from now on."],

  // Now and then, about something that plainly happened. Never a hint about the position.
  lostQueen: ["Ouch, there goes your queen.", "Oof. That was your queen."],
  tookQueen: ["You got the queen!", "Bye bye, queen."],
  newQueen: ["A brand new queen for them."],

  won: ["You won! Well played.", "And that’s a win! Lovely stuff."],
  drew: ["It’s a draw.", "A draw. Honours even."],
  lostGame: ["That one’s theirs. Good fight.", "You lost this one. Another go?"],
  cancelled: ["The game was cancelled."],
  mate: ["By checkmate."],
  theyResigned: ["They resigned."],
  youResigned: ["You resigned."],
  theyFlagged: ["They ran out of time."],
  youFlagged: ["You ran out of time."],
  theyLeft: ["They left the game."],
  stalemate: ["Stalemate."],

  // When talked to
  listening: ["I’m listening.", "Go ahead, I’m all ears."],
  help: ["Just say one word: play, repeat, time, status, draw, undo, resign, quiet, or help. When I ask you something, say yes or no."],
  never: ["Okay, never mind."],
  noClock: ["There’s no clock in this game."],
  youHave: ["You have"],
  underMinute: ["less than ten seconds"],
  overHour: ["more than an hour"],
  askDraw: ["Offer them a draw?"],
  askResign: ["Resign? Are you sure?"],
  askTakeback: ["Ask them to take your move back?"],
  askStranger: ["Look for someone to play now?"],
  drawSent: ["Draw offered."],
  takebackSent: ["I’ve asked them."],
  cantNow: ["I can’t do that right now."],
  starting: ["Alright, starting a game."],
  setUpFirst: ["Set up the board first, then I’ll start it."],
  quiet: ["Okay, I’ll keep quiet."],
  tapPlay: ["Tap Play for that one."],

  // Who it is, and what they write. A name, or anything without a recording, is read by the phone's own voice.
  against: ["You’re playing"],
  computer: ["You’re playing the computer."],
  wantsToPlay: ["wants to play you."],
  theySay: ["They say"],
  chatOn: ["Okay, I’ll read the chat too."],
  chatOff: ["Okay, I won’t read the chat."],

  // What's wrong with the setup, the picture or the connection
  setupWrong: ["The setup isn’t right yet."],
  swapped: ["Two pieces look swapped"],
  tooMany: ["There’s a piece too many"],
  turned: ["The board is turned the wrong way. White needs a light square in the right corner."],
  noBoard: ["I can’t find the board. Get all sixty-four squares in the picture."],
  cutOff: ["The board is cut off. Move the phone back a little."],
  tooLow: ["The phone is too low, so the pieces hide each other. Raise it a bit."],
  tooFar: ["The board looks very small. Bring the phone closer."],
  tooDark: ["It’s too dark for me to see the pieces."],
  frozen: ["The camera stopped. I’m starting it again."],
  cameraOff: ["The camera is off."],
  allGood: ["Everything’s working. I can see the board, and it matches the game."],
  offline: ["The connection to Lichess dropped."],
  online: ["We’re back online."],
};

// What most people write in a chess chat, Lichess's own ready-made messages first
const CHAT = [
  [/^(hello|hi|hey|hey there|hi there|hello there)$/, "Hello!"], [/^(good luck|gl)$/, "Good luck!"], [/^(have fun|hf)$/, "Have fun!"], [/^(good luck,? ?(and )?have fun|gl ?hf|hf ?gl)$/, "Good luck, have fun!"],
  [/^(you too|u2|u too|same to you)$/, "You too!"], [/^(good game|gg)$/, "Good game!"], [/^(well played|wp)$/, "Well played!"], [/^(gg ?wp|good game,? well played)$/, "Good game, well played!"],
  [/^(thank you|thanks|thx|ty|tysm|thank u)$/, "Thank you!"], [/^(i('ve| have)? got to go|gtg|g2g)$/, "I’ve got to go."], [/^(bye|bye bye|goodbye|cya|see you)$/, "Bye!"],
  [/^(np|no problem|no worries|yw)$/, "No problem!"], [/^(nice|nice move|good move|nice one)$/, "Nice move!"], [/^(lol|haha+|hehe|ha ha|xd|rofl|lmao)$/, "Ha ha!"], [/^(sorry|sry|my bad)$/, "Sorry!"],
  [/^(rematch|again)$/, "Rematch?"], [/^(brb|be right back)$/, "Be right back."], [/^(oops|ops|whoops)$/, "Oops!"],
];
// A name as it would be read: "VelvetRook_99" is Velvet Rook 99
export const sayName = (name) => ({ text: name.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([a-zA-Z])(\d)/g, "$1 $2").trim() });
export const sayChat = (text) => {
  const plain = text.toLowerCase().replaceAll("’", "'").replace(/[^a-z0-9', ]/g, "").replace(/\s+/g, " ").replace(/[, ]+$/, "").trim();
  const known = CHAT.find(([pattern]) => pattern.test(plain))?.[1];
  // No web addresses or walls of the same letter
  const free = text.replace(/https?:\/\/\S+/g, "a link").replace(/(.)\1{3,}/g, "$1$1").slice(0, 140);
  return [pick("theySay"), known ?? { text: free }];
};

// How the game ended, from outcomeOf
export const sayOutcome = ({ result }, status) => {
  const won = result === "won";
  const how = { mate: "mate", resign: won ? "theyResigned" : "youResigned", outoftime: won ? "theyFlagged" : "youFlagged", timeout: won ? "theyLeft" : null, stalemate: "stalemate" }[status];
  if (result === "none") return [pick("cancelled")];
  const end = pick({ won: "won", lost: "lostGame", draw: "drew" }[result]);
  // Time can also run out in a draw, when nobody has the pieces to win
  return how && (result !== "draw" || how === "stalemate") ? [...LINES[how], end] : [end];
};

const who = (name) => cap(name);
const at = (square) => square.toUpperCase();
export const pick = (key) => LINES[key][Math.random() < 0.6 ? 0 : Math.floor(Math.random() * LINES[key].length)];

const ending = (move) => (move.mate ? ["Checkmate."] : move.check ? ["Check!"] : []);
const extras = (move) => [...(move.enPassant ? ["en passant."] : []), ...(move.promotion ? [`and becomes a ${move.promotion}.`] : []), ...ending(move)];

// A move as players call it, or in full with both squares, for making it on the board. The words match rules.js's moveInWords.
export const sayMove = (move, full = false) => {
  if (move.castle) {
    const rank = move.from[1], [king, from, to] = move.castle === "king" ? ["G", "H", "F"] : ["C", "A", "D"];
    return [`Castles ${move.castle} side.`, ...(full ? [`King to ${king}${rank}.`, `Rook from ${from}${rank}`, `to ${to}${rank}.`] : []), ...ending(move)];
  }
  if (!full && !move.ambiguous) return [`${who(move.name)} ${move.capture ? "takes" : "to"} ${at(move.to)}.`, ...extras(move)];
  const middle = !move.capture ? [`to ${at(move.to)}.`] : full && move.takenName && !move.enPassant ? [`takes the ${move.takenName}`, `on ${at(move.to)}.`] : [`takes ${at(move.to)}.`];
  return [`${who(move.name)} from ${at(move.from)}`, ...middle, ...extras(move)];
};
export const sayPieceFrom = (name, square) => `${who(name)} from ${at(square)}`;
export const sayTo = (square) => `to ${at(square)}.`;
export const sayPlaces = (squares) => squares.flatMap((square, i) => [...(i > 0 ? ["and"] : []), `on ${at(square)}.`]);
export const sayBelongs = (name, square) => [`The ${name} belongs`, `on ${at(square)}.`];

// A clock, as roughly as a person would say it
export const sayTime = (ms) => {
  const start = pick("youHave");
  const seconds = Math.floor(ms / 1000);
  if (seconds < 10) return [start, ...LINES.underMinute];
  if (seconds >= 3600) return [start, ...LINES.overHour];
  if (seconds < 60) return [start, `${Math.floor(seconds / 10) * 10} seconds.`];
  const minutes = Math.floor(seconds / 60), rest = Math.floor((seconds % 60) / 10) * 10;
  const spoken = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return minutes < 10 && rest > 0 ? [start, spoken, `and ${rest} seconds.`] : [start, spoken];
};

export const everyLine = () => {
  const all = new Set([...Object.values(LINES).flat(), ...CHAT.map(([, line]) => line)]);
  const add = (...texts) => texts.forEach((text) => all.add(text));
  for (const square of SQUARES) {
    add(`to ${square}.`, `takes ${square}.`, `on ${square}.`);
    for (const piece of PIECES) {
      add(`${cap(piece)} to ${square}.`, `${cap(piece)} takes ${square}.`, `${cap(piece)} from ${square}`);
    }
  }
  for (const side of ["king", "queen"]) add(`Castles ${side} side.`);
  for (const piece of PIECES) {
    add(`takes the ${piece}`, `The ${piece} belongs`);
  }
  for (const piece of ["knight", "bishop", "rook", "queen"]) add(`and becomes a ${piece}.`);
  for (let i = 1; i < 60; i++) add(`${i} ${i === 1 ? "minute" : "minutes"}`);
  for (let i = 10; i < 60; i += 10) add(`${i} seconds.`, `and ${i} seconds.`);
  add("en passant.", "and", "Check!", "Checkmate.");
  return [...all];
};
