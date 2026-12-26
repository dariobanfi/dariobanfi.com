// Chess helpers on top of the recorder library's rules: positions, Lichess's move notation, and moves in words.
import { makeBoard, newGame, parseUci, START_FEN } from "../lib/recorder.js";
import { NAMES } from "./pieces.js";

export { START_FEN };
const FILES = "abcdefgh";
const LETTER = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };

export const squareName = (i) => FILES[i % 8] + (Math.floor(i / 8) + 1);
export const squareIndex = (name) => FILES.indexOf(name[0]) + 8 * (Number(name[1]) - 1);

// A FEN's pieces as 64 symbols in the order a1, b1 ... h8: "N" is a white knight, "n" a black one, null an empty square
export const placementOf = (fen) => {
  const squares = Array(64).fill(null);
  fen.split(" ")[0].split("/").forEach((row, r) => {
    let file = 0;
    for (const c of row) {
      if (c >= "1" && c <= "8") file += Number(c);
      else squares[(7 - r) * 8 + file++] = c;
    }
  });
  return squares;
};

// Lichess can write castling as "king takes own rook" (e1h1); everything here uses the king's own move (e1g1)
export const standardUci = (board, uci) => {
  const { from, to } = parseUci(uci) ?? {};
  if (from === undefined) return uci;
  const squares = board.position.board;
  const king = squares.get(from);
  const rook = squares.get(to);
  if (king?.role !== "king" || rook?.role !== "rook" || rook.color !== king.color) return uci;
  return squareName(from) + squareName(from - (from % 8) + (to > from ? 6 : 2));
};

// The game after a list of moves as Lichess sends them. Throws if one is illegal.
export const boardAfter = (start, ucis) => {
  const board = makeBoard(newGame(start));
  for (const uci of ucis) {
    if (board.playUci(standardUci(board, uci)) === null) throw new Error(`Illegal move ${uci} in ${board.fen}`);
  }
  return board;
};

const copyOf = (board) => makeBoard({ start: board.start, moves: board.moves });

// Everything worth knowing about a move before it is played on `board`
export const describeMove = (board, rawUci) => {
  const uci = standardUci(board, rawUci);
  const { from, to, promotion } = parseUci(uci);
  const position = board.position;
  const piece = position.board.get(from);
  const taken = position.board.get(to);
  const isPawn = piece.role === "pawn";
  const enPassant = isPawn && !taken && from % 8 !== to % 8;
  const castle = piece.role === "king" && Math.abs((from % 8) - (to % 8)) === 2 ? (to > from ? "king" : "queen") : null;
  // Whether another piece of the same kind could go there too, so its square has to be said
  const rivals = position.legalMoves().filter((m) => m.to === to && m.from !== from && position.board.get(m.from).role === piece.role);
  const after = copyOf(board);
  after.playUci(uci);
  return {
    uci,
    san: after.history.at(-1).san,
    color: piece.color,
    symbol: piece.color === "white" ? LETTER[piece.role].toUpperCase() : LETTER[piece.role],
    name: piece.role,
    from: squareName(from),
    to: squareName(to),
    capture: Boolean(taken) || enPassant,
    takenName: enPassant ? "pawn" : (taken?.role ?? null),
    enPassant,
    castle,
    promotion: promotion ?? null,
    ambiguous: rivals.length > 0,
    check: after.position.isCheck(),
    mate: after.position.isCheckmate(),
  };
};

const cap = (text) => text[0].toUpperCase() + text.slice(1);
const ending = (m) => (m.mate ? ", checkmate" : m.check ? ", check" : "");

// A move in words. Short is how players call moves ("Knight takes E5"); full names both squares, for moving the pieces.
export const moveInWords = (m, full = false) => {
  const from = m.from.toUpperCase();
  const to = m.to.toUpperCase();
  if (m.castle) {
    const rank = m.from[1];
    const [king, rookFrom, rookTo] = m.castle === "king" ? ["G", "H", "F"] : ["C", "A", "D"];
    const side = `Castles ${m.castle} side`;
    return (full ? `${side}. King to ${king}${rank}, rook from ${rookFrom}${rank} to ${rookTo}${rank}` : side) + ending(m);
  }
  const who = cap(m.name) + (full || m.ambiguous ? ` from ${from}` : "");
  let text = m.capture ? `${who} takes ${full && m.takenName ? `the ${m.takenName} on ` : ""}${to}` : `${who} to ${to}`;
  if (m.enPassant) text += ", en passant";
  if (m.promotion) text += `, promotes to a ${m.promotion}`;
  return text + ending(m);
};

// The move as big text beside its piece: "f6", "×e5+", "0-0"
export const moveInFigures = (m) => {
  const tail = m.mate ? "#" : m.check ? "+" : "";
  if (m.castle) return (m.castle === "king" ? "0-0" : "0-0-0") + tail;
  const from = m.ambiguous ? m.from : "";
  return `${from}${m.capture ? "×" : ""}${m.to}${tail}`;
};

// Each legal move with the pieces as they stand after it, to match against what the camera sees
export const candidatesOf = (board) => {
  const before = placementOf(board.fen);
  return board.position.legalMoves().map((move) => {
    const uci = squareName(move.from) + squareName(move.to) + (move.promotion ? LETTER[move.promotion] : "");
    const next = copyOf(board);
    next.playUci(uci);
    const after = placementOf(next.fen);
    return { uci, after, changed: after.flatMap((s, i) => (s === before[i] ? [] : [i])) };
  });
};

export const pieceName = (symbol) => NAMES[symbol.toLowerCase()];
export const pieceColor = (symbol) => (symbol === symbol.toLowerCase() ? "black" : "white");
