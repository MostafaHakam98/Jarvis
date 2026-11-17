export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'waiting';

/**
 * The voice-mode visual: a soft, living sphere. It follows your microphone while you talk, the reply's loudness
 * while Jarvis speaks, and swirls gently while it thinks. Colours come from CSS (--orb-a, --orb-b, --orb-c).
 */
export class Orb {
  state: OrbState = 'idle';
  private target = 0;
  private level = 0;
  private envelope: number[] = [];
  private envelopeStart = 0;
  private frame = 0;
  private readonly motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  constructor(private readonly canvas: HTMLCanvasElement) {}

  /** Microphone loudness, 0 to 1. */
  listen(level: number) { this.target = level; }
  /** Loudness every 1/30 s of the sentence that starts playing now. */
  speak(envelope: number[]) { this.envelope = envelope; this.envelopeStart = performance.now(); }
  start() { if (!this.frame) this.frame = requestAnimationFrame(time => this.draw(time)); }
  stop() { cancelAnimationFrame(this.frame); this.frame = 0; }

  private draw(time: number) {
    this.frame = requestAnimationFrame(next => this.draw(next));
    const canvas = this.canvas;
    const scale = devicePixelRatio || 1;
    const width = canvas.clientWidth * scale; const height = canvas.clientHeight * scale;
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const context = canvas.getContext('2d')!;
    const still = this.motionPreference.matches;
    const t = still ? 0 : time / 1000;

    let goal = this.target;
    if (this.state === 'speaking') {
      const index = Math.floor((time - this.envelopeStart) / (1000 / 30));
      goal = this.envelope.length ? this.envelope[Math.min(index, this.envelope.length - 1)] ?? 0 : 0.35 + 0.25 * Math.sin(t * 9) * Math.sin(t * 3.1);
      if (index >= this.envelope.length) goal *= 0.3;
    } else if (this.state === 'thinking') goal = 0.18 + 0.08 * Math.sin(t * 2.2);
    else if (this.state !== 'listening') goal = 0.06 + 0.04 * Math.sin(t * 1.4);
    this.level += (goal - this.level) * (goal > this.level ? 0.35 : 0.12);
    const level = still ? 0.1 : this.level;

    const style = getComputedStyle(canvas);
    const colors = ['--orb-a', '--orb-b', '--orb-c'].map(name => style.getPropertyValue(name).trim() || '#7c8cff');
    const cx = width / 2; const cy = height / 2;
    const base = Math.min(width, height) * 0.28;
    context.clearRect(0, 0, width, height);

    // Halo.
    const halo = context.createRadialGradient(cx, cy, base * 0.6, cx, cy, Math.min(cx, cy, base * (1.9 + level * 0.8)));
    halo.addColorStop(0, `${colors[0]}55`); halo.addColorStop(1, `${colors[0]}00`);
    context.fillStyle = halo; context.fillRect(0, 0, width, height);

    // Three translucent layers, each wobbling on its own rhythm.
    for (let layer = 2; layer >= 0; layer--) {
      const radius = base * (1 + level * (0.18 + layer * 0.07)) * (1 + layer * 0.06);
      const wobble = (0.025 + level * 0.11) * (1 + layer * 0.35);
      context.beginPath();
      for (let step = 0; step <= 120; step++) {
        const angle = (step / 120) * Math.PI * 2;
        const offset = Math.sin(angle * 3 + t * (1.1 + layer * 0.3) + layer) * 0.5 + Math.sin(angle * 5 - t * (1.6 - layer * 0.2) + layer * 2) * 0.3 + Math.sin(angle * 2 + t * 0.7) * 0.2;
        const r = radius * (1 + wobble * offset);
        const x = cx + Math.cos(angle) * r; const y = cy + Math.sin(angle) * r;
        if (step) context.lineTo(x, y); else context.moveTo(x, y);
      }
      context.closePath();
      const spin = this.state === 'thinking' ? t * 1.4 : t * 0.25;
      const gradient = context.createLinearGradient(cx + Math.cos(spin) * radius, cy + Math.sin(spin) * radius, cx - Math.cos(spin) * radius, cy - Math.sin(spin) * radius);
      gradient.addColorStop(0, colors[(layer) % 3]!); gradient.addColorStop(0.55, colors[(layer + 1) % 3]!); gradient.addColorStop(1, colors[(layer + 2) % 3]!);
      context.globalAlpha = layer ? 0.32 : 1;
      context.shadowColor = colors[0]!; context.shadowBlur = layer ? 0 : base * (0.35 + level * 0.5);
      context.fillStyle = gradient; context.fill();
    }
    // A glassy highlight makes it read as a sphere.
    context.globalAlpha = 1; context.shadowBlur = 0;
    const shine = context.createRadialGradient(cx - base * 0.35, cy - base * 0.4, 0, cx - base * 0.35, cy - base * 0.4, base * 0.9);
    shine.addColorStop(0, 'rgba(255,255,255,0.55)'); shine.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = shine;
    context.beginPath(); context.arc(cx, cy, base * (1 + level * 0.15), 0, Math.PI * 2); context.fill();
  }
}
