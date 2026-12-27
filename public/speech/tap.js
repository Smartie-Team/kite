// Hands over microphone audio as 16 kHz mono. Each sample is the average of those it replaces.
registerProcessor("kite-tap", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Float32Array(1600);
    this.n = 0;
    this.sum = 0;
    this.weight = 0;
    this.step = sampleRate / 16000;
  }
  process([input]) {
    const ch = input[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      let left = 1;
      while (left > 1e-9) {
        const take = Math.min(left, this.step - this.weight);
        this.sum += ch[i] * take;
        this.weight += take;
        left -= take;
        if (this.weight < this.step - 1e-9) continue;
        this.out[this.n++] = this.sum / this.step;
        this.sum = this.weight = 0;
        if (this.n < this.out.length) continue;
        this.port.postMessage(this.out);
        this.out = new Float32Array(1600);
        this.n = 0;
      }
    }
    return true;
  }
});
