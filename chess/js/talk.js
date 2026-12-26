// What the player says, turned into something to do. Works on words alone, so it can be tested without a microphone.

const NUMBERS = { one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, ate: 8 };
const PIECES = { pawn: "pawn", pawns: "pawn", knight: "knight", knights: "knight", horse: "knight", bishop: "bishop", bishops: "bishop", rook: "rook", rooks: "rook", castle: "rook", queen: "queen", king: "king" };
const SOUND_ALIKE = "bcdeg"; // letters that rhyme

// The recogniser only listens for these, which is what makes it so accurate
export const VOCABULARY = [...new Set((
  "a b c d e f g h one two three four five six seven eight ten fifteen thirty twenty pawn pawns knight knights horse bishop bishops rook rooks queen king "
  + "castle castles side short long takes take captures capture with to on from check mate promote becomes move "
  + "yes yeah yep sure okay no nope cancel never mind send that "
  + "what whats what's where wheres where's who whose is are the my your their his in did they play played do i you can have has left "
  + "who's playing name write wrote chat message how much many time clock turn opponent again say repeat last please help should best good hint "
  + "offer accept decline draw resign give up back undo "
  + "be quiet stop talking listening louder speak the board looks right flip camera "
  + "new game start continue against computer level anyone somebody stranger plus white black hello hi hey thanks thank want like and am me it's"
).split(" ").filter(Boolean)), "[unk]"];

const squaresIn = (words) => {
  const found = [];
  words.forEach((word, i) => {
    const rank = NUMBERS[words[i + 1]];
    // "Knight to e4": the "to" after a letter is only a two when nothing better follows
    if (!/^[a-h]$/.test(word) || !rank) return;
    if (["to", "for", "too"].includes(words[i + 1]) && /^[a-h]$/.test(words[i + 2] ?? "") && NUMBERS[words[i + 3]]) return;
    found.push({ square: word + rank, at: i });
  });
  return found;
};

// The legal moves that fit what was said. `moves` are descriptions of all of them (see describeMove).
const movesMeant = (words, moves, from) => {
  const text = words.join(" ");
  const castle = /castl(e|es|ing)/.test(text) && (/\b(queen|long)\b/.test(text) ? "queen" : /\b(king|short)\b/.test(text) ? "king" : "any");
  if (castle && !squaresIn(words).length) return { asked: true, fits: moves.filter((m) => m.castle && (castle === "any" || m.castle === castle)) };
  const squares = squaresIn(words);
  const becomesAt = words.findIndex((word) => word === "promote" || word === "becomes");
  const cut = becomesAt < 0 ? words.length : becomesAt;
  const named = words.slice(0, cut).map((word, i) => ({ name: PIECES[word], i })).filter(({ name }) => name);
  const takes = words.findIndex((word) => /^(take|capture)s?$/.test(word));
  // "Knight takes queen", "take the queen with the knight"
  const taker = named.find(({ i }) => takes < 0 || i < takes) ?? named.find(({ i }) => words.slice(0, i).includes("with"));
  const victim = takes < 0 ? undefined : named.find(({ i }) => i > takes && taker?.i !== i);
  const to = squares.at(-1)?.square;
  const start = squares.length > 1 ? squares[0].square : from;
  if (!to && !(takes >= 0 && victim)) return { asked: false, fits: [] };
  // "Knight b d2", "rook one to e1"
  const hint = !start && squares.length === 1 ? words.slice(0, squares[0].at).filter((word, i, all) => /^[b-h]$/.test(word) || (word === "a" && PIECES[all[i - 1]])).at(-1) : undefined;
  const piece = taker?.name ?? (becomesAt >= 0 || (takes < 0 && !start && !hint) ? "pawn" : undefined);
  const became = words.slice(cut).map((word) => PIECES[word]).find(Boolean);
  const fit = (target, strict = true) => moves.filter((m) => (!target || m.to === target) && (!piece || m.name === piece) && (!start || m.from === start)
    && (!strict || !hint || m.from[0] === hint) && (takes < 0 || m.capture) && (!victim || m.takenName === victim.name) && (!became || !m.promotion || m.promotion === became));
  let fits = fit(to);
  if (!fits.length && hint) fits = fit(to, false);
  if (!fits.length && to) {
    // A letter that rhymes with the one heard, or "e" heard as "a"
    const others = SOUND_ALIKE.includes(to[0]) ? [...SOUND_ALIKE, ...(to[0] === "e" ? ["a"] : [])] : to[0] === "a" ? ["e", "h"] : [];
    fits = others.flatMap((letter) => fit(letter + to[1]));
  }
  return { asked: true, fits };
};

// `text`: what was heard. `moves`: the player's legal moves, empty when it isn't their turn. `from`: a square already picked.
// Returns { kind, ... }, or null for anything that isn't meant for the app.
export const understand = (text, { moves = [], from = null, asking = false } = {}) => {
  const words = text.toLowerCase().replaceAll("[unk]", "?").split(/\s+/).filter(Boolean);
  const strange = words.filter((word) => word === "?").length;
  if (words.length === 0 || strange * 3 > words.length) return null;
  const said = words.filter((word) => word !== "?").join(" ");
  const has = (pattern) => new RegExp(`\\b(?:${pattern})\\b`).test(said);

  const plain = words.filter((word) => !["please", "okay", "hey", "sure", "?"].includes(word));
  if (/^(yes|yeah|yep|sure|okay)( (yes|yeah|yep|sure|okay|please|send( that)?|do that))*$/.test(said) || /^(send)( that)?$/.test(said)) return asking || said === "yes" ? { kind: "yes" } : null;
  if (/^(no|nope|cancel|never mind)( (no|nope|thanks|cancel|never mind))*$/.test(said)) return { kind: "no" };

  if (has("should|best|hint|good") && has("what|whats|what's|is|hint|move|play")) return { kind: "noHints" };
  if (has("resign|give up")) return { kind: "resign" };
  if (has("draw")) return { kind: has("decline|no") ? "declineDraw" : has("accept|take") ? "acceptDraw" : "draw" };
  if (has("take (that|the move|my move|move) back|take back|undo|move back")) return { kind: "takeback" };
  if (has("how much|how many|clock|time")) return { kind: "time", mine: !has("they|their|opponent|his") };
  if (/\b(who|whos|who's)\b.*\b(playing|opponent|against)\b/.test(said) || has("opponent's name|their name")) return { kind: "who" };
  if (has("write|wrote|written|chat|message") || (has("what did they") && has("say"))) return { kind: "chat" };
  if (has("whose turn|who is|my turn|their turn|your turn|is that my")) return { kind: "turn" };
  if (has("(am i|are you|i|king) in check|is that check")) return { kind: "inCheck" };
  if (has("be quiet|stop talking")) return { kind: "quiet" };
  if (has("stop listening")) return { kind: "stopListening" };
  if (has("flip") && has("camera")) return { kind: "flip" };
  if (has("board") && has("right|good")) return { kind: "boardRight" };
  if (has("help|what can (i|you) (say|do)")) return { kind: "help" };
  if (has("new game|start|continue|play (against )?(the )?(computer|anyone|somebody|stranger)|against")) {
    const after = (word) => NUMBERS[words[words.indexOf(word) + 1]];
    const time = /\b(five|ten|fifteen|thirty) plus (three|five|ten|twenty)\b/.exec(said);
    const value = { three: 3, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30 };
    return {
      kind: has("continue") ? "continue" : "start", rival: has("computer") ? "computer" : has("anyone|somebody|stranger") ? "anyone" : null,
      level: words.includes("level") ? after("level") ?? null : null, time: time ? `${value[time[1]]}+${value[time[2]]}` : null, color: has("white") ? "white" : has("black") ? "black" : null,
    };
  }
  const squares = squaresIn(words);
  const piece = words.map((word) => PIECES[word]).find(Boolean);
  if (has("where|wheres|where's") && piece) return { kind: "where", piece, mine: !has("their|his|opponent") };
  if (has("what|whats|what's|who") && has("on") && squares.length) return { kind: "whatsOn", square: squares.at(-1).square };
  if (has("repeat|again|last move|(what|whats|what's) (did|move|was|the)|they (play|played)|they do")) return { kind: "again" };

  const { asked, fits } = movesMeant(plain, moves, from);
  if (asked) return { kind: "move", fits };
  if (from && squares.length) return { kind: "move", fits: [] };
  if (has("thanks|thank you")) return { kind: "thanks" };
  if (/^(hello|hi|hey)\b/.test(said) && words.length <= 3) return { kind: "hello" };
  return { kind: "unclear" };
};
