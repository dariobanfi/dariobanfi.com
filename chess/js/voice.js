// What the player hears. The phone may face away from them, so every step of a game has a sound or a sentence.

const PREFERRED = ["Ava", "Zoe", "Evan", "Samantha", "Daniel", "Karen", "Google US English", "Google UK English Female"];

export class Voice {
  constructor() {
    this.on = true;
    this.audio = null;
    this.voice = null;
    this.waiting = [];
    this.current = null;
  }

  // Phones only let a page make sound once it has been tapped, so this runs from the first button pressed
  unlock() {
    // Plays even with the ring switch on silent
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* older Safari */ }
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

  #pick() {
    const english = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
    const rank = (v) => { const i = PREFERRED.findIndex((name) => v.name.startsWith(name)); return (i < 0 ? 99 : i) - (/premium|enhanced/i.test(v.name) ? 50 : 0); };
    return english.sort((a, b) => rank(a) - rank(b))[0] ?? null;
  }

  // Says a sentence after whatever is being said. With `now`, drops the rest and says it at once.
  say(text, { now = false } = {}) {
    if (!this.on || !text) return;
    if (now) {
      this.waiting = [];
      if (this.current) { this.current = null; window.speechSynthesis?.cancel(); }
    }
    this.waiting.push(text);
    this.#next();
  }

  #next() {
    if (this.current || this.waiting.length === 0 || !("speechSynthesis" in window)) return;
    const words = new SpeechSynthesisUtterance(this.waiting.shift());
    this.voice ??= this.#pick();
    if (this.voice) words.voice = this.voice;
    words.lang = this.voice?.lang ?? "en-US";
    words.rate = 0.95;
    this.current = words; // also keeps Safari from dropping it halfway
    const done = () => {
      clearTimeout(limit);
      if (this.current === words) { this.current = null; this.#next(); }
    };
    // Safari sometimes never reports the end of a sentence
    const limit = setTimeout(done, 2500 + words.text.length * 110);
    words.onend = done;
    words.onerror = done;
    speechSynthesis.resume?.(); // Safari can be left paused after a call or another app
    speechSynthesis.speak(words);
  }

  quiet() {
    this.waiting = [];
    this.current = null;
    window.speechSynthesis?.cancel();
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
    for (const [delay, frequency, length, volume, type] of notes) this.#tone(now + delay, frequency, length, volume, type);
  }

  // A wooden knock: the board matches the game
  knock() { this.#play([[0, 210, 0.09, 0.5, "triangle"], [0, 940, 0.03, 0.18]]); }
  // Two rising notes: your move went out
  sent() { this.#play([[0, 620, 0.09, 0.3], [0.09, 930, 0.16, 0.3]]); }
  // Two falling notes: something needs you
  trouble() { this.#play([[0, 440, 0.16, 0.3, "triangle"], [0.17, 330, 0.26, 0.3, "triangle"]]); }
}
