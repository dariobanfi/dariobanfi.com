// The microphone, and a speech recogniser that runs on the phone. No sound leaves it. The browser's own recogniser isn't used:
// it goes deaf on iPhones with iOS 27 once the page has played a sound.

const MODEL = new URL("../voice/ears-1.tar.gz", import.meta.url).href; // 28 MB, kept on the phone after the first time
const WORKER = new URL("../lib/vosk/worker.js", import.meta.url);
const WASM = new URL("../lib/vosk/vosk.wasm", import.meta.url).href;

const KEPT = "woodpusher.ears"; // set once the model is on the phone
export const LISTENING = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

const session = (type) => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* older Safari */ } };

export class Ears extends EventTarget {
  // `vocabulary`: the words to listen for. `deaf`: whether to ignore what comes in right now, as when the app itself is talking.
  constructor({ vocabulary, deaf }) {
    super();
    Object.assign(this, { vocabulary, deaf, state: "off", stream: null, nodes: [] });
  }

  #become(state) {
    this.state = state;
    this.dispatchEvent(new Event("state"));
  }

  #load() {
    this.loading ??= new Promise((resolve, reject) => {
      const worker = new Worker(WORKER, { type: "module" });
      worker.onerror = () => reject(new Error("The speech recognition didn’t start."));
      worker.onmessage = ({ data }) => {
        if (data?.event === "load") {
          try { localStorage.setItem(KEPT, "yes"); } catch { /* private mode */ }
          resolve(worker);
        }
        else if (data?.event === "error" && !data.recognizerId) reject(new Error(data.error));
        else if (data?.event === "result" && data.result?.text) this.#hear(data.result);
      };
      worker.postMessage({ action: "set", key: "logLevel", value: -1 });
      worker.postMessage({ action: "load", modelUrl: MODEL, wasmUrl: WASM });
    }).catch((error) => { this.loading = null; throw error; });
    return this.loading;
  }

  // Whether the model still has to be downloaded
  get fresh() { try { return localStorage.getItem(KEPT) !== "yes"; } catch { return true; } }

  #hear({ text, result = [] }) {
    if (this.state !== "on") return;
    const sure = result.length ? result.reduce((sum, { conf }) => sum + conf, 0) / result.length : 1;
    this.dispatchEvent(new CustomEvent("heard", { detail: { text, sure } }));
  }

  // `given`: sound from the microphone, when it was allowed together with the camera
  async start(given = null) {
    if (this.state !== "off") return given?.getTracks().forEach((track) => track.stop());
    this.#become("starting");
    try {
      session("play-and-record");
      const audio = (this.audio ??= new (window.AudioContext ?? window.webkitAudioContext)());
      const stream = (this.stream = given ?? await navigator.mediaDevices.getUserMedia({ audio: LISTENING }));
      const [worker] = await Promise.all([this.#load(), audio.audioWorklet.addModule(new URL("./mic.js", import.meta.url))]);
      if (this.stream !== stream || this.state !== "starting") return stream.getTracks().forEach((track) => track.stop());
      // Without a tap on the page yet this may never finish; the first tap then does it
      await Promise.race([audio.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]);
      const id = `ears-${Date.now()}`;
      worker.postMessage({ action: "create", recognizerId: id, sampleRate: audio.sampleRate, grammar: JSON.stringify(this.vocabulary) });
      worker.postMessage({ action: "set", recognizerId: id, key: "words", value: true });
      const source = audio.createMediaStreamSource(stream), mic = new AudioWorkletNode(audio, "mic", { numberOfOutputs: 0 });
      this.heardAt = performance.now();
      mic.port.onmessage = ({ data }) => {
        this.heardAt = performance.now();
        if (this.deaf()) data.fill(0);
        for (let i = 0; i < data.length; i++) data[i] *= 32768;
        worker.postMessage({ action: "audioChunk", recognizerId: id, data, sampleRate: audio.sampleRate }, [data.buffer]);
      };
      source.connect(mic);
      stream.getAudioTracks()[0].onended = () => this.stop();
      this.nodes = [source, mic];
      this.finish = () => worker.postMessage({ action: "remove", recognizerId: id });
      this.#become("on");
      clearInterval(this.watch);
      this.watch = setInterval(() => this.#check(), 1000);
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  // On a tap: phones hold the sound back until there has been one
  wake() { if (this.state === "on" && this.audio.state !== "running") this.audio.resume().catch(() => {}); }

  // The phone can cut off the microphone, after a call or once its own voice has spoken. Picks it up again.
  async #check() {
    const gone = performance.now() - this.heardAt;
    if (this.state !== "on" || gone < 2500 || document.visibilityState !== "visible") return;
    // Only a tap helps here, and starting over could bring up the question about the microphone again
    if (gone < 6000 || this.audio.state !== "running") return void this.audio.resume?.().catch(() => {});
    this.stop();
    await this.start().catch(() => {});
  }

  stop() {
    clearInterval(this.watch);
    this.stream?.getTracks().forEach((track) => track.stop());
    for (const node of this.nodes) { node.disconnect(); if (node.port) node.port.onmessage = null; }
    this.finish?.();
    Object.assign(this, { stream: null, nodes: [], finish: null });
    session("playback"); // louder, and plays even with the ring switch on silent
    this.#become("off");
  }
}
