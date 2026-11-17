// Endpointing only decides when to finalize audio; it never transcribes or executes.
export class SpeechEndpoint {
  private speechMs = 0; private silenceMs = 0; private finished = false;
  constructor(private readonly silenceLimitMs = 2200, private readonly threshold = 0.012) {}
  acceptPCM(bytes: Uint8Array): boolean {
    if (this.finished || bytes.length < 2) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let power = 0;
    const samples = Math.floor(bytes.length / 2);
    for (let index = 0; index < samples; index++) power += (view.getInt16(index * 2, true) / 32768) ** 2;
    const ms = samples / 16;
    if (Math.sqrt(power / samples) >= this.threshold) { this.speechMs += ms; this.silenceMs = 0; }
    else if (this.speechMs >= 250) this.silenceMs += ms;
    if (this.speechMs >= 250 && this.silenceMs >= this.silenceLimitMs) { this.finished = true; return true; }
    return false;
  }
}
