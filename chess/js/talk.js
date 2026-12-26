// What the player can say: single words, because those are heard reliably. Moves are the camera's job.

// What to say, other words that do the same, what it does, and where it works
export const COMMANDS = [
  { word: "play", also: ["start"], does: "Start a game with the settings on the screen" },
  { word: "repeat", also: ["again"], does: "Hear the last move again" },
  { word: "time", also: ["clock"], does: "Hear how much time you have" },
  { word: "status", also: ["camera"], does: "Check the camera, the board and the connection" },
  { word: "draw", also: [], does: "Offer a draw, or answer one" },
  { word: "undo", also: [], does: "Ask to take your move back" },
  { word: "resign", also: ["surrender"], does: "Give up the game" },
  { word: "quiet", also: ["silence"], does: "Stop talking" },
  { word: "help", also: [], does: "Show these words" },
];
const ANSWERS = { yes: ["yes", "yeah", "yep"], no: ["no", "nope"] };
export const PROMOTIONS = ["queen", "rook", "bishop", "knight"];

const MEANINGS = new Map([
  ...COMMANDS.flatMap(({ word, also }) => [word, ...also].map((said) => [said, word])),
  ...Object.entries(ANSWERS).flatMap(([kind, words]) => words.map((said) => [said, kind])),
  ...PROMOTIONS.map((name) => [name, name]),
]);

// Everyday words, so that talk in the room is heard as what it is and not bent into a command
const OTHERS = "a about all and are at back bad be big board but can check chess come could day did eat for game get good got had has have he her here him his how i if in is it just king know let like look made make me more move my new nice not now of off okay on one or out over pawn piece place please really right said say see she should so some take tell than thank that the their them then there they thing think this three to too two up want was way we well were what when where which white black who why will with would wow yesterday you your".split(" ");
export const VOCABULARY = [...new Set([...MEANINGS.keys(), ...OTHERS]), "[unk]"];

// The command in what was heard, or null when it wasn't one. Only a word on its own counts, give or take one short one: a breath or a noise is
// often heard as a little word next to it.
export const understand = (text) => {
  const words = text.toLowerCase().split(/\s+/).filter((word) => word && word !== "please" && word !== "okay");
  const commands = words.filter((word) => MEANINGS.has(word)), others = words.filter((word) => !MEANINGS.has(word));
  if (commands.length === 0 || commands.length > 2 || others.length > 1 || !others.every((word) => /^\w{1,4}$/.test(word))) return null;
  const [meant, ...rest] = commands.map((word) => MEANINGS.get(word));
  return rest.every((other) => other === meant) ? meant : null;
};
