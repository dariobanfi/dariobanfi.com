// The board on the screen: pieces, last move, an arrow for the move to make, and tapping out a move by hand.
import { pieceMarkup } from "./pieces.js";

const NS = "http://www.w3.org/2000/svg";
const SIZE = 45;
const make = (name, attributes = {}, parent) => {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent?.append(node);
  return node;
};

export class BoardView {
  #flipped = false;
  #pieces = new Map(); // square -> { symbol, node }

  constructor(host, onTap) {
    this.svg = make("svg", { viewBox: "0 0 360 360", class: "board", role: "img", "aria-label": "Chess board" });
    this.squares = make("g", { class: "squares" }, this.svg);
    this.marks = make("g", { class: "marks" }, this.svg);
    this.labels = make("g", { class: "labels" }, this.svg);
    this.pieces = make("g", { class: "pieces" }, this.svg);
    this.top = make("g", { class: "top" }, this.svg);
    this.#drawSquares();
    this.svg.addEventListener("click", (event) => {
      const box = this.svg.getBoundingClientRect();
      const x = Math.floor(((event.clientX - box.left) / box.width) * 8);
      const y = Math.floor(((event.clientY - box.top) / box.height) * 8);
      if (x >= 0 && x < 8 && y >= 0 && y < 8) onTap?.(this.#at(x, y));
    });
    host.append(this.svg);
  }

  // Column and row on the screen <-> square
  #at(x, y) { return this.#flipped ? y * 8 + (7 - x) : (7 - y) * 8 + x; }
  #place(square) {
    const file = square % 8, rank = Math.floor(square / 8);
    return this.#flipped ? [7 - file, rank] : [file, 7 - rank];
  }
  #middle(square) { return this.#place(square).map((v) => v * SIZE + SIZE / 2); }

  #drawSquares() {
    this.squares.replaceChildren();
    this.labels.replaceChildren();
    make("rect", { width: 360, height: 360, class: "light" }, this.squares);
    let dark = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if ((x + y) % 2 === 1) dark += `M${x * SIZE} ${y * SIZE}h45v45h-45z`;
    make("path", { d: dark, class: "dark" }, this.squares);
    for (let i = 0; i < 8; i++) {
      const file = this.#at(i, 7), rank = this.#at(0, i);
      make("text", { x: i * SIZE + 41.5, y: 357, class: `tag end ${i % 2 === 0 ? "on-dark" : "on-light"}` }, this.labels).textContent = "abcdefgh"[file % 8];
      make("text", { x: 2.5, y: i * SIZE + 10.5, class: `tag ${i % 2 === 1 ? "on-dark" : "on-light"}` }, this.labels).textContent = Math.floor(rank / 8) + 1;
    }
  }

  setSide(color) {
    const flipped = color === "black";
    if (flipped === this.#flipped) return;
    this.#flipped = flipped;
    this.#drawSquares();
    for (const [square, piece] of this.#pieces) this.#move(piece.node, square);
  }

  #move(node, square) {
    const [x, y] = this.#place(square);
    node.style.transform = `translate(${x * SIZE}px, ${y * SIZE}px)`;
  }

  // `placement` is 64 symbols (see rules.js). A piece that moved slides from its old square.
  setPosition(placement) {
    const next = new Map();
    const spare = [];
    for (const [square, piece] of this.#pieces) placement[square] === piece.symbol ? next.set(square, piece) : spare.push({ square, ...piece });
    placement.forEach((symbol, square) => {
      if (symbol === null || next.has(square)) return;
      const i = spare.findIndex((piece) => piece.symbol === symbol);
      let node;
      if (i >= 0) [{ node }] = spare.splice(i, 1);
      else {
        node = make("g", { class: "man" });
        node.innerHTML = pieceMarkup(symbol);
        this.pieces.append(node);
      }
      this.#move(node, square);
      next.set(square, { symbol, node });
    });
    for (const { node } of spare) node.remove();
    this.#pieces = next;
  }

  // last: squares of the last move; arrows: [from, to] pairs; wrong: squares that don't match; picked and targets: a move being tapped
  setMarks({ last = [], arrows = [], wrong = [], picked = null, targets = [] } = {}) {
    this.marks.replaceChildren();
    this.top.replaceChildren();
    const square = (s, name) => {
      const [x, y] = this.#place(s);
      make("rect", { x: x * SIZE, y: y * SIZE, width: SIZE, height: SIZE, class: name }, this.marks);
    };
    for (const s of last) square(s, "last");
    if (picked !== null) square(picked, "picked");
    for (const s of targets) {
      const [cx, cy] = this.#middle(s);
      make("circle", { cx, cy, r: 7, class: "target" }, this.top);
    }
    for (const s of wrong) {
      const [x, y] = this.#place(s);
      make("rect", { x: x * SIZE + 2, y: y * SIZE + 2, width: SIZE - 4, height: SIZE - 4, rx: 6, class: "wrong" }, this.top);
    }
    for (const [from, to] of arrows) {
      const [x1, y1] = this.#middle(from), [x2, y2] = this.#middle(to);
      const length = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / length, uy = (y2 - y1) / length;
      const tip = [x2 - ux * 3, y2 - uy * 3], neck = [x2 - ux * 21, y2 - uy * 21], start = [x1 + ux * 8, y1 + uy * 8];
      const p = (point, side) => `${(point[0] - uy * side).toFixed(1)} ${(point[1] + ux * side).toFixed(1)}`;
      make("path", { class: "arrow", d: `M${p(start, 4.5)}L${p(neck, 4.5)}L${p(neck, 13)}L${tip.map((v) => v.toFixed(1)).join(" ")}L${p(neck, -13)}L${p(neck, -4.5)}L${p(start, -4.5)}Z` }, this.top);
    }
  }
}
