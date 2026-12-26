// Runs beside the sound: hands the microphone's samples on in pieces of about a tenth of a second
registerProcessor("mic", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(4096);
    this.filled = 0;
  }

  process([[samples]]) {
    if (!samples) return true;
    this.piece.set(samples, this.filled);
    this.filled += samples.length;
    if (this.filled === this.piece.length) {
      this.port.postMessage(this.piece, [this.piece.buffer]);
      this.piece = new Float32Array(4096);
      this.filled = 0;
    }
    return true;
  }
});
