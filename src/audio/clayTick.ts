let sharedContext: AudioContext | null = null;
const noiseBuffers = new WeakMap<AudioContext, AudioBuffer>();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clayNoiseBuffer(context: AudioContext): AudioBuffer {
  const cached = noiseBuffers.get(context);
  if (cached) {
    return cached;
  }
  const length = Math.floor(context.sampleRate * 0.024);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let index = 0; index < length; index += 1) {
    const progress = index / length;
    data[index] = (Math.random() * 2 - 1) * Math.exp(-progress * 12);
  }
  noiseBuffers.set(context, buffer);
  return buffer;
}

export async function ensureClayAudioContext(): Promise<AudioContext | null> {
  if (typeof window === 'undefined' || typeof window.AudioContext === 'undefined') {
    return null;
  }
  if (!sharedContext) {
    try {
      sharedContext = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      return null;
    }
  }
  if (sharedContext.state === 'suspended') {
    try {
      await sharedContext.resume();
    } catch {
      return null;
    }
  }
  return sharedContext.state === 'running' ? sharedContext : null;
}

export function playClayTick(intensity = 1): boolean {
  const context = sharedContext;
  if (!context || context.state !== 'running') {
    return false;
  }
  const amount = clamp(intensity, 0.25, 1);
  const now = context.currentTime;

  const body = context.createOscillator();
  body.type = 'sine';
  body.frequency.setValueAtTime(172, now);
  body.frequency.exponentialRampToValueAtTime(91, now + 0.052);

  const bodyFilter = context.createBiquadFilter();
  bodyFilter.type = 'lowpass';
  bodyFilter.frequency.setValueAtTime(620, now);
  bodyFilter.Q.setValueAtTime(0.7, now);

  const bodyGain = context.createGain();
  bodyGain.gain.setValueAtTime(0.0001, now);
  bodyGain.gain.exponentialRampToValueAtTime(0.028 * amount, now + 0.004);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

  body.connect(bodyFilter);
  bodyFilter.connect(bodyGain);
  bodyGain.connect(context.destination);
  body.start(now);
  body.stop(now + 0.065);

  const knock = context.createBufferSource();
  knock.buffer = clayNoiseBuffer(context);
  const knockFilter = context.createBiquadFilter();
  knockFilter.type = 'bandpass';
  knockFilter.frequency.setValueAtTime(780, now);
  knockFilter.Q.setValueAtTime(5.5, now);
  const knockGain = context.createGain();
  knockGain.gain.setValueAtTime(0.011 * amount, now);
  knockGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);
  knock.connect(knockFilter);
  knockFilter.connect(knockGain);
  knockGain.connect(context.destination);
  knock.start(now);
  knock.stop(now + 0.026);
  return true;
}
