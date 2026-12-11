/**
 * Studio extraction — what plain video can honestly tell you.
 *
 * A freely swinging pendulum (or any free-decay oscillator) observed through
 * a camera yields its oscillation frequency and decay envelope directly.
 * From frequency, small-angle pendulum length falls out of omega^2 = g/L.
 * Mass is NOT observable without a known applied force — the result says so
 * rather than inventing a number. This is the same identifiability honesty
 * as the extraction act, applied to real camera footage.
 */
import {
  computeSpectrum,
  dominantSpectrumFrequency,
  computeAutocorrelation,
  autocorrelationFrequency,
  findExtrema,
} from '../physics/inverse';
import type { TrackedSample } from './tracker';

export interface StudioExtraction {
  readonly frequencyHz: number;
  readonly periodSeconds: number;
  /** Small-angle pendulum length in meters, if the motion reads as a pendulum swing. */
  readonly pendulumLengthMeters: number | null;
  /** Exponential decay rate of the swing amplitude, per second. */
  readonly decayPerSecond: number;
  readonly dampingRatio: number;
  /** Peak-to-mean amplitude in pixels — the size of the swing on screen. */
  readonly amplitudePixels: number;
  /** Phase offset in radians at t = 0 so cos(2*pi*f*t + phaseRad) aligns with the clip. */
  readonly phaseRad: number;
  readonly vertical: boolean;
  readonly sampleCount: number;
  readonly durationSeconds: number;
  /** Share of spectral energy near the dominant rhythm — low means unsteady footage, and every number here is a rough guess. */
  readonly spectralPurity: number;
  readonly honestNotes: string[];
}

const GRAVITY = 9.81;

export function extractFromTrack(samples: readonly TrackedSample[]): StudioExtraction | null {
  const notes: string[] = [];
  if (samples.length < 40) {
    return null;
  }
  const duration = samples[samples.length - 1].timeSeconds - samples[0].timeSeconds;
  if (duration < 2) {
    return null;
  }
  const fps = (samples.length - 1) / duration;

  // Use whichever axis swings more — a pendulum sways horizontally, a bounce
  // is vertical; the physics of the rhythm does not care which way gravity points.
  const xs = samples.map((s) => s.x);
  const ys = samples.map((s) => s.y);
  const spread = (vs: number[]) => Math.max(...vs) - Math.min(...vs);
  const vertical = spread(ys) > spread(xs) * 1.15;
  const axis = vertical ? ys : xs;
  // Three-point smoothing — pixel-quantization noise in real footage is
  // high-frequency, the swing is not; a light pass strips noise without
  // touching the rhythm being measured.
  const smooth = axis.map((_, i) => {
    const a = axis[Math.max(0, i - 1)];
    const b = axis[i];
    const c = axis[Math.min(axis.length - 1, i + 1)];
    return (a + b + b + c) / 4;
  });
  const mean = smooth.reduce((a, b) => a + b, 0) / smooth.length;
  const centered = smooth.map((x) => x - mean);

  const spectrum = computeSpectrum(centered, fps);
  const fftHz = dominantSpectrumFrequency(spectrum);
  const autocorr = computeAutocorrelation(centered, fps);
  const acHz = autocorrelationFrequency(autocorr, fps);
  const frequencyHz = acHz ? acHz * 0.65 + fftHz * 0.35 : fftHz;
  if (!(frequencyHz > 0.05 && frequencyHz < 15)) {
    return null;
  }
  const periodSeconds = 1 / frequencyHz;

  // Spectral purity: how much of the signal's energy sits at the dominant
  // rhythm. A clean swing concentrates; camera shake smears energy across
  // every frequency. Low purity means the numbers below are built on mud —
  // the honest move is to say so, not to present them with quiet confidence.
  let peakIndex = 1;
  let peakMag = 0;
  for (let i = 1; i < spectrum.length; i += 1) {
    if (spectrum[i].frequency < 0.15 || spectrum[i].frequency > 4) continue;
    if (spectrum[i].magnitude > peakMag) { peakMag = spectrum[i].magnitude; peakIndex = i; }
  }
  let peakPower = 0;
  let totalPower = 0;
  for (let i = 1; i < spectrum.length; i += 1) {
    const p = spectrum[i].magnitude * spectrum[i].magnitude;
    totalPower += p;
    if (Math.abs(i - peakIndex) <= 2) peakPower += p;
  }
  const spectralPurity = totalPower > 0 ? peakPower / totalPower : 0;

  // Decay envelope: the true extrema of the centered swing, fitted against
  // their real timestamps. A swing's peaks are the only honest places to read
  // its amplitude — sampling fixed windows catches whatever phase the window
  // happens to land on and quietly corrupts the slope.
  const t0 = samples[0].timeSeconds;
  const timed = centered.map((x, i) => ({ t: samples[i].timeSeconds - t0, x }));
  const extrema = findExtrema(timed, 0, periodSeconds);
  const amplitudes: number[] = extrema.map((e) => Math.abs(e.amplitude));
  const extremumTimes: number[] = extrema.map((e) => e.t);
  let decayPerSecond = 0;
  if (amplitudes.length >= 3) {
    // Log-linear fit of the amplitude envelope against true time.
    const pairs = amplitudes
      .map((a, i) => ({ a, t: extremumTimes[i] }))
      .filter((p) => p.a > 0);
    const n = pairs.length;
    const meanT = pairs.reduce((acc, p) => acc + p.t, 0) / n;
    const meanL = pairs.reduce((acc, p) => acc + Math.log(p.a), 0) / n;
    let num = 0;
    let den = 0;
    for (const p of pairs) {
      num += (p.t - meanT) * (Math.log(p.a) - meanL);
      den += (p.t - meanT) ** 2;
    }
    decayPerSecond = den > 0 ? Math.max(0, -num / den) : 0;
  }

  const omega = 2 * Math.PI * frequencyHz;
  const dampingRatio = decayPerSecond > 0 ? decayPerSecond / omega : 0;
  const amplitudePixels = amplitudes.length > 0 ? amplitudes[0] : Math.max(...centered.map(Math.abs));

  let cosProj = 0;
  let sinProj = 0;
  for (let i = 0; i < centered.length; i += 1) {
    const t = samples[i].timeSeconds;
    const weight = Math.exp(-decayPerSecond * Math.max(0, t - t0));
    cosProj += centered[i] * weight * Math.cos(omega * t);
    sinProj += centered[i] * weight * Math.sin(omega * t);
  }
  const phaseRad = Math.atan2(-sinProj, cosProj);

  // Small-angle pendulum length from omega^2 = g/L. Honest range gate:
  // frequencies implying sub-centimeter or kilometer lengths are not pendulums.
  const length = GRAVITY / (omega * omega);
  // The length claim only holds for a gravity pendulum — a vertical bounce is
  // a spring-mass rhythm, where the same number would be a lie with units.
  const pendulumLengthMeters = !vertical && length > 0.02 && length < 20 ? length : null;
  if (vertical) {
    notes.push('the motion is vertical — this is a bounce, not a pendulum swing, so length is not claimed');
  } else if (pendulumLengthMeters === null) {
    notes.push('the rhythm does not read as a simple gravity swing — length is not claimed');
  }
  if (spectralPurity < 0.55) {
    notes.unshift('the footage is unsteady — the rhythm is blurred by camera motion, so read every number here as a rough guess, not a measurement');
  } else if (spectralPurity < 0.7) {
    notes.unshift('the footage is somewhat unsteady — the rhythm read is fair but not clean');
  }
  notes.push('mass cannot be read from free motion alone — a known push would be needed');
  if (dampingRatio < 0.005) {
    notes.push('the swing barely fades — damping is near zero or the clip is short');
  }

  return {
    frequencyHz,
    periodSeconds,
    pendulumLengthMeters,
    decayPerSecond,
    dampingRatio,
    amplitudePixels,
    phaseRad,
    vertical,
    sampleCount: samples.length,
    durationSeconds: duration,
    spectralPurity,
    honestNotes: notes,
  };
}
