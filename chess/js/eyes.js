// The camera and what it reads: loads the recognition model, runs it on the video, and reports the board and the moves.
import { createRecorder, DEFAULT_MODEL_URL, loadModel } from "../lib/recorder.js";
import { DETAIL, SIDE } from "./hand.js";
import { LISTENING } from "./ears.js";

const TEST = ["localhost", "127.0.0.1"].includes(location.hostname) ? (globalThis.woodpusherTest ?? {}) : {};
const STORE = "woodpusher-model";

// The model is a 22 MB download, kept on the phone after the first time
const fetchModel = async (url, onProgress) => {
  const store = await globalThis.caches?.open(STORE).catch(() => null);
  const kept = await store?.match(url).catch(() => null);
  if (kept) return URL.createObjectURL(await kept.blob());
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The recognition model didn’t download (${response.status}).`);
  const total = Number(response.headers.get("content-length")) || 21784640;
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    onProgress(Math.min(1, size / total));
  }
  const blob = new Blob(parts, { type: "application/octet-stream" });
  await store?.put(url, new Response(blob)).catch(() => {});
  return URL.createObjectURL(blob);
};

// How sure the model must be of where the board is: squares that agree on it, and their spread in squares
const isGood = (fit) => fit !== null && fit.inliers >= 40 && fit.sigma <= 0.6;

export class Eyes extends EventTarget {
  constructor(video) {
    super();
    this.video = video;
    this.model = null;
    this.recorder = null;
    this.stream = null;
    this.position = null;
    this.facing = "environment";
    this.goodAt = 0;
    this.startedAt = 0;
  }

  #tell(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  load(onProgress = () => {}) {
    this.loading ??= (async () => {
      const url = await fetchModel(TEST.modelUrl ?? DEFAULT_MODEL_URL, onProgress);
      this.model = await loadModel({ modelUrl: url, wasmUrl: TEST.wasmUrl });
      URL.revokeObjectURL(url);
      this.recorder = createRecorder({
        model: this.model,
        video: this.video,
        play: true,
        // Reads no moves until a game starts: it is White's turn, and it watches for Black
        color: "black",
        timed: false,
        maxFps: 5,
        onDetect: (detection) => this.#read(detection),
        onUpdate: (game) => this.#tell("move", { uci: game.lastMove, moves: game.moves }),
        onError: (error) => this.#tell("fault", { error }),
      });
      // A game may have started while the model was still loading
      if (this.position) this.begin(this.position);
      if (this.stream) this.recorder.start();
    })().catch((error) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  #read(detection) {
    const now = (this.readAt = performance.now());
    const good = isGood(detection.board);
    if (good) this.goodAt = now;
    this.#tell("reading", { now, good, corners: good ? detection.board.corners : null, update: detection.update });
  }

  // Part of what the camera sees now, in grey, for a SceneWatch
  picture({ x, y, width, height }) {
    const size = SIDE * DETAIL;
    this.canvas ??= Object.assign(document.createElement("canvas"), { width: size, height: size });
    const context = this.canvas.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingQuality = "high";
    context.fillRect(0, 0, size, size);
    const [across, down] = [size / width, size / height];
    context.drawImage(this.video, -x * across, -y * down, this.video.videoWidth * across, this.video.videoHeight * down);
    const { data } = context.getImageData(0, 0, size, size);
    return Uint8Array.from({ length: size * size }, (_, i) => (data[4 * i] * 3 + data[4 * i + 1] * 6 + data[4 * i + 2]) / 10);
  }

  // Whether the picture is still coming in. Call it about once a second.
  get flowing() {
    const now = performance.now(), { currentTime } = this.video;
    if (currentTime !== this.lastFrame) Object.assign(this, { lastFrame: currentTime, frameAt: now });
    return now - Math.min(this.frameAt ?? now, this.readAt ?? now) < 4500;
  }

  // How bright the whole picture is, from 0 to 255
  brightness() {
    const { videoWidth: width, videoHeight: height } = this.video;
    if (!width) return null;
    const picture = this.picture({ x: 0, y: 0, width, height });
    let sum = 0;
    for (let i = 0; i < picture.length; i += 37) sum += picture[i];
    return sum / Math.ceil(picture.length / 37);
  }

  // With `microphone`, asks for both at once, so that the phone puts one question instead of two. Returns the sound, if any.
  async openCamera(facing = this.facing, deviceId, microphone = false) {
    this.closeCamera();
    this.facing = facing;
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } };
    const which = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } };
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("No camera here", "NotSupportedError");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphone && LISTENING, video: { ...which, ...size } });
    const sound = stream.getAudioTracks();
    for (const track of sound) stream.removeTrack(track);
    this.stream = stream;
    this.startedAt = this.readAt = this.frameAt = performance.now();
    const [track] = stream.getVideoTracks();
    // Another app or a call can take the camera away
    track.addEventListener("ended", () => { if (this.stream === stream) { this.closeCamera(); this.#tell("camera-lost"); } });
    this.video.srcObject = stream;
    await this.video.play().catch(() => {});
    this.recorder?.start();
    return sound.length > 0 ? new MediaStream(sound) : null;
  }

  closeCamera() {
    this.recorder?.pause();
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.video.srcObject = null;
  }

  async cameras() {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    return devices.filter(({ kind, label }) => kind === "videoinput" && label);
  }

  // Watches for moves by `color` from the given position (`moves` as numbered SAN)
  follow(position) {
    this.position = position;
    const { start, moves, color, fromOpponent } = position;
    this.recorder?.setColor(color);
    this.recorder?.setGame({ start, moves, fromOpponent });
  }

  // Starts over from a position with a fresh memory
  begin(position) {
    this.position = position;
    const { start, moves, color } = position;
    this.recorder?.setColor(color);
    this.recorder?.reset(start);
    this.recorder?.setGame({ start, moves, fromOpponent: false });
  }

  // Shows the board but takes no moves
  rest() {
    this.position = null;
    this.recorder?.setColor("black");
    this.recorder?.reset("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  }
}
