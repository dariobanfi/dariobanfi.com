// What the player hears. The phone may face away from them, so every step of a game has a sound or a sentence. The sentences are
// recordings of short pieces (see lines.js), so any voice can be put in their place. The phone's own voice is only a stand-in
// for while they load.

const STORE = "woodpusher-voice";
export const SPEAKERS = ["jessica", "puck"];
const STAND_INS = ["Ava", "Zoe", "Evan", "Samantha", "Google US English"]; // the phone's own voices, best first
const VERSION = 1; // of the recordings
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

// Where the sound in a recording starts and ends. Some browsers leave the encoder's silence in.
const soundIn = (buffer) => {
  const samples = buffer.getChannelData(0);
  let start = 0, end = samples.length;
  while (start < end && Math.abs(samples[start]) < 0.004) start += 1;
  while (end > start && Math.abs(samples[end - 1]) < 0.004) end -= 1;
  return { buffer, offset: start / buffer.sampleRate, length: (end - start) / buffer.sampleRate };
};

export class Voice {
  constructor() {
    this.on = true;
    this.audio = null;
    this.speaker = null; // { name, sounds, bytes } once loaded
    this.decoded = new Map();
    this.waiting = [];
    this.current = null;
    this.quietAt = 0; // when the last sound ends, on the page's clock
  }

  // Phones only let a page make sound once it has been tapped, so this runs from the first button pressed
  unlock() {
    // Plays even with the ring switch on silent
    try { if (navigator.audioSession && navigator.audioSession.type !== "play-and-record") navigator.audioSession.type = "playback"; } catch { /* older Safari */ }
    try {
      this.audio ??= new (window.AudioContext ?? window.webkitAudioContext)();
      this.audio.resume();
    } catch { /* no sound here */ }
    if (this.unlocked || !("speechSynthesis" in window)) return;
    this.unlocked = true;
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    speechSynthesis.speak(silent);
  }

  async use(name) {
    this.wanted = name;
    const [index, bytes] = await Promise.all([fetchKept(at(`${name}-${VERSION}.json`)), fetchKept(at(`${name}-${VERSION}.bin`))]);
    if (this.wanted !== name) return;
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

  async #sound(piece) {
    const known = this.decoded.get(piece);
    if (known) return known;
    const [start, length] = this.speaker.sounds[piece];
    const sound = soundIn(await this.audio.decodeAudioData(this.speaker.bytes.slice(start, start + length)));
    this.decoded.set(piece, sound);
    if (this.decoded.size > 80) this.decoded.delete(this.decoded.keys().next().value);
    return sound;
  }

  async #next() {
    if (this.current || this.waiting.length === 0) return;
    const { pieces: whole, chat } = this.waiting.shift();
    // Up to where the voice changes; the rest follows at once
    const free = typeof whole[0] !== "string";
    const change = whole.findIndex((piece) => (typeof piece !== "string") !== free);
    const pieces = change < 0 ? whole : whole.slice(0, change);
    const rest = change < 0 ? null : { pieces: whole.slice(change), chat };
    const line = (this.current = { sources: [], chat });
    const done = () => {
      clearTimeout(line.limit);
      if (this.current !== line) return;
      this.current = null;
      if (rest) { this.waiting.unshift(rest); return this.#next(); }
      this.quietAt = performance.now();
      setTimeout(() => this.#next(), 180);
    };
    if (free) return this.#standIn(pieces.map(({ text }) => text).join(" "), line, done);
    const { speaker, audio } = this;
    if (speaker === null || audio === null || !pieces.every((piece) => piece in speaker.sounds)) return this.#standIn(pieces.join(" "), line, done);
    try {
      if (audio.state !== "running") await Promise.race([audio.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
      // Some browsers can't decode the recordings, and one doesn't even say so
      const sounds = await Promise.race([Promise.all(pieces.map((piece) => this.#sound(piece))), new Promise((_, fail) => setTimeout(fail, 3000, new Error("The recordings don’t play here.")))]);
      if (this.current !== line) return;
      let when = audio.currentTime + 0.03;
      sounds.forEach(({ buffer, offset, length }, i) => {
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(audio.destination);
        source.start(when, offset, length);
        line.sources.push(source);
        when += length + (/[.!?]$/.test(pieces[i]) ? 0.2 : 0.035);
      });
      // Not `onended`: it never comes if a phone call stops the sound
      line.limit = setTimeout(done, (when - audio.currentTime) * 1000);
    } catch (error) {
      console.error(error);
      this.speaker = null;
      if (this.current === line) this.#standIn(pieces.join(" "), line, done);
    }
  }

  #standIn(text, line, done) {
    if (!("speechSynthesis" in window)) return done();
    const words = (line.words = new SpeechSynthesisUtterance(text)); // kept, or Safari drops it halfway
    const english = speechSynthesis.getVoices().filter(({ lang }) => lang.startsWith("en"));
    const best = STAND_INS.map((name) => english.find((voice) => voice.name.startsWith(name))).find(Boolean);
    if (best) words.voice = best;
    words.lang = best?.lang ?? "en-US";
    // Safari sometimes never reports the end of a sentence
    line.limit = setTimeout(done, 2500 + text.length * 110);
    words.onend = done;
    words.onerror = done;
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
    for (const source of line.sources) try { source.stop(); } catch { /* already over */ }
    if (line.words) window.speechSynthesis?.cancel();
  }

  #tone(at, frequency, length, volume, type = "sine") {
    const { audio } = this;
    const wave = audio.createOscillator(), gain = audio.createGain();
    wave.type = type;
    wave.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    wave.connect(gain).connect(audio.destination);
    wave.start(at);
    wave.stop(at + length + 0.02);
  }

  #play(notes) {
    if (!this.on || this.audio === null) return;
    if (this.audio.state !== "running") this.audio.resume?.();
    const now = this.audio.currentTime + 0.01;
    this.quietAt = Math.max(this.quietAt, performance.now() + 300);
    for (const [delay, frequency, length, volume, type] of notes) this.#tone(now + delay, frequency, length, volume, type);
  }

  // A wooden knock: the board matches the game
  knock() { this.#play([[0, 210, 0.09, 0.5, "triangle"], [0, 940, 0.03, 0.18]]); }
  // Two rising notes: your move went out
  sent() { this.#play([[0, 620, 0.09, 0.3], [0.09, 930, 0.16, 0.3]]); }
  // Two falling notes: something needs you
  trouble() { this.#play([[0, 440, 0.16, 0.3, "triangle"], [0.17, 330, 0.26, 0.3, "triangle"]]); }
}
