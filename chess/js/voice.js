// What the player hears. The phone may face away from them, so every step of a game has a sound or a sentence. The sentences are
// recordings of short pieces (see lines.js), so any voice can be put in their place. The phone's own voice is only a stand-in
// for while they load.

const STORE = "woodpusher-voice";
export const SPEAKERS = ["jessica", "puck"];
const STAND_INS = ["Ava", "Zoe", "Evan", "Samantha", "Google US English"]; // the phone's own voices, best first
const VERSION = 3; // of the recordings
const at = (file) => new URL(`../voice/${file}`, import.meta.url).href;

const fetchKept = async (url) => {
  const store = await globalThis.caches?.open(STORE).catch(() => null);
  const kept = await store?.match(url);
  if (kept) return kept.arrayBuffer();
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  await store?.put(url, answer.clone()).catch(() => {}); // no room, or private mode
  return answer.arrayBuffer();
};

const RATE = 24000;
// The sound in a recording without the silence around it. Some browsers leave the encoder's in.
const soundIn = (buffer) => {
  const samples = buffer.getChannelData(0);
  let start = 0, end = samples.length;
  while (start < end && Math.abs(samples[start]) < 0.004) start += 1;
  while (end > start && Math.abs(samples[end - 1]) < 0.004) end -= 1;
  return samples.slice(start, end);
};
const silence = (seconds) => new Float32Array(Math.round(seconds * RATE));
// Samples as a WAV file, which every browser plays
const wavOf = (parts) => {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const view = new DataView(new ArrayBuffer(44 + length * 2));
  const text = (at, letters) => [...letters].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + length * 2, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, length * 2, true);
  let at = 44;
  for (const part of parts) for (const v of part) { view.setInt16(at, Math.max(-1, Math.min(1, v)) * 32767, true); at += 2; }
  return new Blob([view], { type: "audio/wav" });
};
// Notes as [delay, frequency, length, volume, softer overtones?]
const notes = (list) => {
  const out = silence(Math.max(...list.map(([delay, , length]) => delay + length)) + 0.03);
  for (const [delay, frequency, length, volume, soft] of list) for (let i = 0, from = Math.round(delay * RATE); i < length * RATE; i++) {
    const t = i / RATE, angle = 2 * Math.PI * frequency * t;
    out[from + i] += volume * Math.min(1, t / 0.004) * Math.exp((-7 * t) / length) * (Math.sin(angle) - (soft ? Math.sin(3 * angle) / 9 : 0));
  }
  return out;
};
// A clock ticking down from `left` ms: once a second, twice a second and higher for the last ten
const ticking = (left) => {
  const tick = notes([[0, 1500, 0.03, 0.3], [0, 480, 0.05, 0.35, true]]), late = notes([[0, 2100, 0.035, 0.4], [0, 760, 0.06, 0.45, true]]);
  const out = silence(left / 1000 + 0.2);
  for (let at = left % 1000; at < left; at += left - at > 10000 ? 1000 : 500) out.set((left - at > 10000 ? tick : late).subarray(0, out.length - Math.round((at / 1000) * RATE)), Math.round((at / 1000) * RATE));
  return out;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Plays through an audio element, not through Web Audio: on iPhones that can fall silent for good while saying it's playing.
// Tells "blocked" when nothing can be heard, "heard" when it can again, and "free" after the phone's own voice has spoken.
export class Voice extends EventTarget {
  constructor() {
    super();
    this.on = true;
    this.speaker = null; // { name, sounds, bytes } once loaded
    this.decoded = new Map();
    this.waiting = [];
    this.current = null;
    this.quietAt = 0; // when the last sound ended, on the page's clock
    this.blocked = false;
    this.pace = 1; // how fast it speaks
    this.clock = null; // the player that ticks, apart from the one that speaks so both can sound at once
    this.free = true; // whether to let the phone's own voice read what has no recording
  }

  // Phones only let a page make sound once it has been tapped, so this runs from the first button pressed, and from any tap
  // after the sound was lost
  unlock() {
    // Plays even with the ring switch on silent
    try { if (navigator.audioSession && navigator.audioSession.type !== "play-and-record") navigator.audioSession.type = "playback"; } catch { /* older Safari */ }
    if (this.current?.playing) return;
    this.player ??= new Audio();
    if (this.unlocked && !this.blocked) return;
    this.unlocked = true;
    this.player.src = URL.createObjectURL(wavOf([silence(0.05)]));
    this.player.play().catch(() => {});
    if (!this.ticks) {
      this.clock ??= new Audio();
      this.clock.src = URL.createObjectURL(wavOf([silence(0.05)]));
      this.clock.play().catch(() => {});
    }
    if (!("speechSynthesis" in window)) return;
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    speechSynthesis.speak(silent);
  }

  // Comes back from being blocked, when the player has tapped the screen
  revive() {
    if (!this.blocked) return;
    this.unlock();
    const missed = this.missed;
    this.#set(false);
    if (missed) { this.waiting.unshift(missed); this.#next(); }
  }

  #set(blocked, missed = null) {
    this.missed = missed;
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    this.dispatchEvent(new Event(blocked ? "blocked" : "heard"));
  }

  async use(name) {
    this.wanted = name;
    const [index, bytes] = await Promise.all([fetchKept(at(`${name}-${VERSION}.json`)), fetchKept(at(`${name}-${VERSION}.bin`))]);
    if (this.wanted !== name) return;
    globalThis.caches?.open(STORE).then(async (store) => { for (const { url } of await store.keys()) if (!url.includes(`-${VERSION}.`)) store.delete(url); }).catch(() => {}); // older recordings
    this.speaker = { name, sounds: JSON.parse(new TextDecoder().decode(index)), bytes };
    this.decoded.clear();
  }

  // Whether anything is sounding now, or was a moment ago
  get speaking() { return this.current !== null || performance.now() < this.quietAt + 350; }

  // Says pieces after whatever is being said. With `now`, drops the rest and says it at once. A piece is the text of a recording,
  // or { text } for anything else, which the phone's own voice reads. `chat` gives way to everything else.
  say(pieces, { now = false, chat = false } = {}) {
    if (!this.on || !pieces?.length) return;
    globalThis.woodpusherTest?.said?.(pieces.map((piece) => piece.text ?? piece));
    if (now) this.quiet();
    const line = { pieces, chat };
    const before = chat ? -1 : this.waiting.findIndex((other) => other.chat);
    if (before < 0) this.waiting.push(line);
    else this.waiting.splice(before, 0, line);
    this.waiting = this.waiting.filter((other, i, all) => !other.chat || all.length - i <= 3); // a flood of messages isn't worth hearing
    if (!chat && this.current?.chat) this.#stop();
    this.#next();
  }

  // Ticks until the time is up, or until it's called with null
  tick(left) {
    if (left === null || !this.on) {
      if (this.ticks) this.clock.pause();
      this.ticks = false;
      return;
    }
    // Goes on as it is, unless the clock was set anew
    if (left < 300 || (this.ticks && Math.abs(performance.now() + left - this.ticksUntil) < 1000)) return;
    this.ticksUntil = performance.now() + left;
    globalThis.woodpusherTest?.ticked?.(left);
    this.ticks = true;
    this.clock ??= new Audio();
    if (this.tickUrl) URL.revokeObjectURL(this.tickUrl);
    this.clock.src = this.tickUrl = URL.createObjectURL(wavOf([ticking(left)]));
    this.clock.play().catch(() => {});
  }

  async #sound(piece) {
    const known = this.decoded.get(piece);
    if (known) return known;
    const [start, length] = this.speaker.sounds[piece];
    this.decoder ??= new (window.OfflineAudioContext ?? window.webkitOfflineAudioContext)(1, RATE, RATE);
    const sound = soundIn(await this.decoder.decodeAudioData(this.speaker.bytes.slice(start, start + length)));
    this.decoded.set(piece, sound);
    if (this.decoded.size > 80) this.decoded.delete(this.decoded.keys().next().value);
    return sound;
  }

  async #next() {
    if (this.current || this.waiting.length === 0) return;
    const { pieces: whole, chat, sound } = this.waiting.shift();
    const line = (this.current = { chat, whole });
    let rest = null;
    const done = () => {
      clearTimeout(line.limit);
      if (this.current !== line) return;
      this.current = null;
      if (rest) { this.waiting.unshift(rest); return this.#next(); }
      this.quietAt = performance.now();
      setTimeout(() => this.#next(), sound ? 20 : 180);
    };
    if (sound) return this.#play([sound], line, done);
    // Up to where the voice changes; the rest follows at once
    const own = typeof whole[0] === "string";
    const change = whole.findIndex((piece) => (typeof piece === "string") !== own);
    const pieces = change < 0 ? whole : whole.slice(0, change);
    rest = change < 0 ? null : { pieces: whole.slice(change), chat };
    if (!own) return this.free ? this.#standIn(pieces.map(({ text }) => text).join(" "), line, done, true) : done();
    const { speaker } = this;
    if (speaker === null || !pieces.every((piece) => piece in speaker.sounds)) return this.#standIn(pieces.join(" "), line, done);
    try {
      // Some browsers can't decode the recordings, and one doesn't even say so
      const sounds = await Promise.race([Promise.all(pieces.map((piece) => this.#sound(piece))), wait(4000).then(() => { throw new Error("The recordings don’t play here."); })]);
      if (this.current !== line) return;
      await this.#play(sounds.flatMap((samples, i) => [samples, silence(i === sounds.length - 1 ? 0.05 : /[.!?]$/.test(pieces[i]) ? 0.2 : 0.035)]), line, done);
    } catch (error) {
      console.error(error);
      this.fails = (this.fails ?? 0) + 1;
      if (this.fails > 2) this.speaker = null;
      if (this.current === line) this.#standIn(pieces.join(" "), line, done);
    }
  }

  // Plays samples and makes sure they are really heard. If not, tries once more with a new player, then says so.
  async #play(parts, line, done) {
    const length = parts.reduce((sum, part) => sum + part.length, 0) / RATE;
    const url = URL.createObjectURL(wavOf(parts));
    for (const again of [false, true]) {
      if (again) this.player = new Audio();
      const player = (this.player ??= new Audio());
      player.src = url;
      player.defaultPlaybackRate = player.playbackRate = line.whole ? this.pace : 1; // the pitch stays
      line.playing = true;
      let refused = false;
      player.play().catch(() => { refused = true; });
      const started = performance.now();
      while (this.current === line && !refused && player.currentTime < 0.02 && !player.ended && performance.now() - started < 1500) await wait(25);
      if (this.current !== line) return URL.revokeObjectURL(url);
      if (player.currentTime >= 0.02 || player.ended) {
        this.#set(false);
        while (this.current === line && !player.ended && performance.now() - started < (length + 2) * 1000) {
          await wait(25);
          if (player.paused && !player.ended && this.current === line) player.play().catch(() => {}); // a call, or another app
        }
        URL.revokeObjectURL(url);
        return done();
      }
    }
    URL.revokeObjectURL(url);
    line.playing = false;
    this.#set(true, line.whole ? { pieces: line.whole, chat: line.chat } : null);
    done();
  }

  #standIn(text, line, done, free = false) {
    if (!("speechSynthesis" in window)) return done();
    const words = (line.words = new SpeechSynthesisUtterance(text)); // kept, or Safari drops it halfway
    const english = speechSynthesis.getVoices().filter(({ lang }) => lang.startsWith("en"));
    const best = STAND_INS.map((name) => english.find((voice) => voice.name.startsWith(name))).find(Boolean);
    if (best) words.voice = best;
    words.lang = best?.lang ?? "en-US";
    const over = () => { if (this.current === line) this.dispatchEvent(new Event("free")); done(); };
    // Safari sometimes never reports the end of a sentence
    line.limit = setTimeout(over, 2500 + text.length * 110);
    words.onend = over;
    words.onerror = over;
    speechSynthesis.resume?.(); // Safari can be left paused after a call or another app
    speechSynthesis.speak(words);
  }

  quiet() {
    this.waiting = [];
    this.#stop();
  }

  #stop() {
    const line = this.current;
    if (line === null) return;
    this.current = null;
    this.quietAt = performance.now();
    clearTimeout(line.limit);
    if (line.playing) this.player.pause();
    if (line.words) window.speechSynthesis?.cancel();
  }

  #note(list) {
    if (!this.on || !this.unlocked) return;
    // Ahead of what's still to be said, but not of what's being said
    this.waiting.unshift({ sound: notes(list) });
    this.#next();
  }

  // A wooden knock: the board matches the game
  knock() { this.#note([[0, 210, 0.12, 0.6, true], [0, 940, 0.04, 0.2]]); }
  // Two rising notes: your move went out
  sent() { this.#note([[0, 620, 0.11, 0.35], [0.09, 930, 0.2, 0.35]]); }
  // Two falling notes: something needs you
  trouble() { this.#note([[0, 440, 0.2, 0.4, true], [0.17, 330, 0.3, 0.4, true]]); }
}
