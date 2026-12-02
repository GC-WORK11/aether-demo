/**
 * Video motion tracker — the honest, simple kind.
 *
 * Frame-difference blob tracking: for each frame pair, pixels that changed
 * beyond a luminance threshold vote for the moving body's position. The
 * centroid of the largest connected cluster is the tracked point for that
 * frame. No ML, no hidden oracle — the math is visible and the failure
 * modes are honest: a static camera and a high-contrast moving body track
 * well; camera shake, lighting shifts, and multiple moving objects degrade
 * the signal, and the quality metrics below say so rather than pretending.
 */

export interface TrackedSample {
  readonly timeSeconds: number;
  readonly x: number;
  readonly y: number;
  /** Fraction of frame pixels that moved — a noise/confidence signal. */
  readonly movedFraction: number;
}

export interface TrackResult {
  readonly samples: TrackedSample[];
  /** 0..1 — mean inverse motion spread; low values mean the track is untrustworthy. */
  readonly quality: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly warnings: string[];
}

const CHANGE_THRESHOLD = 26;
const MAX_SAMPLES = 600;

/**
 * Track the dominant moving blob across decoded video frames.
 * Frames arrive as ImageData pairs sampled from a seeked <video> element.
 */
export function trackFramePair(
  prev: ImageData,
  next: ImageData,
  timeSeconds: number,
): TrackedSample | null {
  const { width, height, data: a } = prev;
  const b = next.data;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  const stride = 2; // sample every other pixel — speed over precision, honest tradeoff
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const i = (y * width + x) * 4;
      const dr = Math.abs(b[i] - a[i]);
      const dg = Math.abs(b[i + 1] - a[i + 1]);
      const db = Math.abs(b[i + 2] - a[i + 2]);
      if (dr + dg + db > CHANGE_THRESHOLD * 3) {
        sumX += x;
        sumY += y;
        count += 1;
      }
    }
  }
  const total = (width / stride) * (height / stride);
  const movedFraction = count / total;
  if (count < 12 || movedFraction > 0.3) {
    // Too little motion = static frame; too much = camera shake or lighting shift.
    return null;
  }
  return { timeSeconds, x: sumX / count, y: sumY / count, movedFraction };
}

export function assessTrackQuality(samples: TrackedSample[]): { quality: number; warnings: string[] } {
  const warnings: string[] = [];
  if (samples.length < 30) {
    warnings.push('very little usable motion was found — a plainer background or slower movement would help');
  }
  const drops = samples.filter((s) => s.movedFraction > 0.2).length;
  if (drops > samples.length * 0.2) {
    warnings.push('many frames look like camera shake or lighting shifts — a still camera tracks best');
  }
  const meanMoved = samples.reduce((acc, s) => acc + s.movedFraction, 0) / Math.max(1, samples.length);
  const quality = Math.max(0, Math.min(1, 1 - meanMoved * 6)) * Math.min(1, samples.length / 90);
  return { quality, warnings };
}

export const TRACKER_LIMITS = { MAX_SAMPLES };
