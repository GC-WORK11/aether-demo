import { rk4Step, springCartDerivative, type PhysicsParams } from './mechanisms';

export interface TimedSample {
  t: number;
  x: number;
}

export interface ForcePulse {
  amplitude: number;
  start: number;
  duration: number;
}

export interface SpectrumBin {
  frequency: number;
  magnitude: number;
}

export interface Extremum {
  t: number;
  amplitude: number;
}

export interface ParameterEstimate {
  mass: number;
  stiffness: number;
  damping: number;
}

export interface OptimizerPathEntry extends ParameterEstimate {
  cost: number;
  iteration: number;
}

export interface InverseResult {
  seed: ParameterEstimate;
  learned: ParameterEstimate;
  frequency: {
    fftHz: number;
    autocorrelationHz: number | null;
    combinedHz: number;
    dampingRatio: number;
    decayPerSecond: number;
  };
  spectrum: SpectrumBin[];
  autocorrelation: Array<{ lagSeconds: number; value: number }>;
  extrema: Extremum[];
  residualSamples: Array<{ t: number; observed: number; reconstructed: number }>;
  reconstruction: TimedSample[];
  rmse: number;
  relativeRmse: number;
  fitConfidence: number;
  sensitivity: ParameterEstimate;
  optimizerPath: OptimizerPathEntry[];
  cost: number;
  iterations: number;
  converged: boolean;
  computationMs: number;
  method: string;
}

export interface RenderedMeasurement {
  samples: TimedSample[];
  trueSamples: TimedSample[];
  fps: number;
  pixelScale: number;
  width: number;
}

export const EXTRACTION_PULSE: ForcePulse = {
  amplitude: 18,
  start: 0.28,
  duration: 0.18,
};

export const EXTRACTION_DURATION_S = 4;
export const EXTRACTION_FPS = 30;

export function pulseForce(t: number, pulse: ForcePulse = EXTRACTION_PULSE): number {
  const phase = (t - pulse.start) / pulse.duration;
  if (phase < 0 || phase > 1) {
    return 0;
  }
  return pulse.amplitude * Math.sin(Math.PI * phase);
}

export function simulateSpringCartTruth(
  params: PhysicsParams,
  duration = EXTRACTION_DURATION_S,
  dt = 1 / 480,
  pulse: ForcePulse = EXTRACTION_PULSE,
): Array<{ t: number; x: number; v: number }> {
  const steps = Math.ceil(duration / dt);
  const output: Array<{ t: number; x: number; v: number }> = [];
  let state = [0, 0];
  let t = 0;
  output.push({ t, x: state[0], v: state[1] });

  for (let index = 0; index < steps; index += 1) {
    state = rk4Step(state, t, dt, (s, time) =>
      springCartDerivative(s, time, params, (forceTime) => pulseForce(forceTime, pulse)),
    );
    t += dt;
    output.push({ t, x: state[0], v: state[1] });
  }

  return output;
}

function interpolateAt(times: Array<{ t: number; x: number }>, target: number): number {
  if (target <= times[0].t) {
    return times[0].x;
  }
  const last = times[times.length - 1];
  if (target >= last.t) {
    return last.x;
  }

  let low = 0;
  let high = times.length - 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (times[middle].t <= target) {
      low = middle;
    } else {
      high = middle;
    }
  }

  const a = times[low];
  const b = times[high];
  const span = Math.max(1e-12, b.t - a.t);
  const amount = (target - a.t) / span;
  return a.x + (b.x - a.x) * amount;
}

export function measureRenderedPositions(
  truth: Array<{ t: number; x: number; v: number }>,
  fps = EXTRACTION_FPS,
  duration = EXTRACTION_DURATION_S,
  pixelScale = 420,
  width = 720,
  referenceX?: number,
): RenderedMeasurement {
  const centerX = referenceX ?? width / 2;
  const count = Math.floor(duration * fps) + 1;
  const samples: TimedSample[] = [];
  const trueSamples: TimedSample[] = [];

  for (let index = 0; index < count; index += 1) {
    const t = index / fps;
    const exact = interpolateAt(truth, t);
    const pixel = Math.round(centerX + exact * pixelScale);
    const measured = (pixel - centerX) / pixelScale;
    samples.push({ t, x: measured });
    trueSamples.push({ t, x: exact });
  }

  return { samples, trueSamples, fps, pixelScale, width };
}

function nextPowerOfTwo(size: number): number {
  let power = 1;
  while (power < size) {
    power *= 2;
  }
  return power;
}

function fftInPlace(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  for (let index = 1, reverse = 0; index < n; index += 1) {
    let bit = n >> 1;
    for (; reverse & bit; bit >>= 1) {
      reverse ^= bit;
    }
    reverse ^= bit;
    if (index < reverse) {
      const temporaryReal = real[index];
      const temporaryImag = imag[index];
      real[index] = real[reverse];
      imag[index] = imag[reverse];
      real[reverse] = temporaryReal;
      imag[reverse] = temporaryImag;
    }
  }

  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const rootReal = Math.cos(angle);
    const rootImag = Math.sin(angle);
    const half = length >> 1;

    for (let start = 0; start < n; start += length) {
      let factorReal = 1;
      let factorImag = 0;
      for (let offset = 0; offset < half; offset += 1) {
        const evenIndex = start + offset;
        const oddIndex = evenIndex + half;
        const oddReal = real[oddIndex] * factorReal - imag[oddIndex] * factorImag;
        const oddImag = real[oddIndex] * factorImag + imag[oddIndex] * factorReal;
        const evenReal = real[evenIndex];
        const evenImag = imag[evenIndex];

        real[evenIndex] = evenReal + oddReal;
        imag[evenIndex] = evenImag + oddImag;
        real[oddIndex] = evenReal - oddReal;
        imag[oddIndex] = evenImag - oddImag;

        const nextReal = factorReal * rootReal - factorImag * rootImag;
        factorImag = factorReal * rootImag + factorImag * rootReal;
        factorReal = nextReal;
      }
    }
  }
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function computeFitConfidence(samples: readonly { observed: number; reconstructed: number }[]): number {
  if (samples.length < 2) {
    return 0;
  }
  const center = mean(samples.map((sample) => sample.observed));
  const variance = mean(samples.map((sample) => (sample.observed - center) ** 2));
  if (variance < 1e-12) {
    return 0;
  }
  const mse = mean(samples.map((sample) => (sample.observed - sample.reconstructed) ** 2));
  return clamp(1 - mse / variance, 0, 1);
}

export function computeSpectrum(values: readonly number[], fps: number): SpectrumBin[] {
  const n = values.length;
  const padded = Math.max(256, nextPowerOfTwo(n));
  const real = new Float64Array(padded);
  const imag = new Float64Array(padded);
  const center = mean(values);

  for (let index = 0; index < n; index += 1) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, n - 1));
    real[index] = (values[index] - center) * window;
  }

  fftInPlace(real, imag);
  const bins: SpectrumBin[] = [];
  for (let index = 0; index < padded / 2; index += 1) {
    bins.push({
      frequency: (index * fps) / padded,
      magnitude: Math.hypot(real[index], imag[index]) / n,
    });
  }
  return bins;
}

function parabolicPeakIndex(values: readonly number[], index: number): number {
  if (index <= 0 || index >= values.length - 1) {
    return index;
  }
  const before = values[index - 1];
  const center = values[index];
  const after = values[index + 1];
  const denominator = before - 2 * center + after;
  if (Math.abs(denominator) < 1e-14) {
    return index;
  }
  const offset = (0.5 * (before - after)) / denominator;
  return index + Math.max(-0.5, Math.min(0.5, offset));
}

export function dominantSpectrumFrequency(spectrum: readonly SpectrumBin[]): number {
  let bestIndex = 1;
  let bestMagnitude = 0;
  for (let index = 1; index < spectrum.length; index += 1) {
    const bin = spectrum[index];
    if (bin.frequency < 0.15 || bin.frequency > 4) {
      continue;
    }
    if (bin.magnitude > bestMagnitude) {
      bestMagnitude = bin.magnitude;
      bestIndex = index;
    }
  }

  if (bestMagnitude <= 0 || bestIndex >= spectrum.length) {
    return 0;
  }

  const magnitudes = spectrum.map((bin) => bin.magnitude);
  const refinedIndex = parabolicPeakIndex(magnitudes, bestIndex);
  const width = spectrum[1]?.frequency ?? 0.1;
  return Math.max(0, refinedIndex * width);
}

export function computeAutocorrelation(values: readonly number[], fps: number): Array<{ lagSeconds: number; value: number }> {
  const center = mean(values);
  const centered = values.map((value) => value - center);
  const maxLag = Math.min(centered.length - 1, Math.floor(centered.length * 0.66));
  const output: Array<{ lagSeconds: number; value: number }> = [];
  let zeroLag = 0;
  for (const value of centered) {
    zeroLag += value * value;
  }
  zeroLag = Math.max(zeroLag, 1e-15);

  for (let lag = 0; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let index = 0; index + lag < centered.length; index += 1) {
      sum += centered[index] * centered[index + lag];
    }
    output.push({ lagSeconds: lag / fps, value: sum / zeroLag });
  }
  return output;
}

export function autocorrelationFrequency(
  autocorrelation: Array<{ lagSeconds: number; value: number }>,
  fps: number,
): number | null {
  const minLag = Math.max(2, Math.floor(0.42 * fps));
  const maxLag = Math.min(autocorrelation.length - 2, Math.floor(2.4 * fps));
  for (let index = minLag; index <= maxLag; index += 1) {
    const previous = autocorrelation[index - 1].value;
    const current = autocorrelation[index].value;
    const next = autocorrelation[index + 1].value;
    if (current > previous && current >= next && current > 0.08) {
      const values = autocorrelation.map((point) => point.value);
      const refined = parabolicPeakIndex(values, index);
      const period = refined / fps;
      return period > 0 ? 1 / period : null;
    }
  }
  return null;
}

function linearRegressionSlope(points: Array<{ x: number; y: number }>): number {
  if (points.length < 2) {
    return 0;
  }
  const xMean = mean(points.map((point) => point.x));
  const yMean = mean(points.map((point) => point.y));
  let numerator = 0;
  let denominator = 0;
  for (const point of points) {
    numerator += (point.x - xMean) * (point.y - yMean);
    denominator += (point.x - xMean) * (point.x - xMean);
  }
  return denominator > 1e-14 ? numerator / denominator : 0;
}

export function findExtrema(
  samples: readonly TimedSample[],
  startTime: number,
  periodSeconds: number,
): Extremum[] {
  const extrema: Extremum[] = [];
  const values = samples.map((sample) => sample.x);
  const peakThreshold = Math.max(...values.map((value) => Math.abs(value))) * 0.12;
  let lastTime = -Infinity;

  for (let index = 1; index < samples.length - 1; index += 1) {
    const sample = samples[index];
    if (sample.t < startTime) {
      continue;
    }
    const amplitude = Math.abs(sample.x);
    if (
      amplitude >= Math.abs(values[index - 1]) &&
      amplitude >= Math.abs(values[index + 1]) &&
      amplitude > peakThreshold &&
      sample.t - lastTime > periodSeconds * 0.42
    ) {
      extrema.push({ t: sample.t, amplitude });
      lastTime = sample.t;
    }
  }

  return extrema;
}

function estimateDamping(extrema: readonly Extremum[], frequencyHz: number): { dampingRatio: number; decayPerSecond: number } {
  if (extrema.length < 3 || frequencyHz <= 0) {
    return { dampingRatio: 0.05, decayPerSecond: 0.25 };
  }
  const points = extrema
    .filter((extremum) => extremum.amplitude > 1e-8)
    .map((extremum) => ({ x: extremum.t, y: Math.log(extremum.amplitude) }));
  const slope = linearRegressionSlope(points);
  const decayPerSecond = Math.max(0, -slope);
  const omegaDamped = 2 * Math.PI * frequencyHz;
  const dampingRatio = decayPerSecond / Math.hypot(decayPerSecond, omegaDamped);
  return {
    dampingRatio: Math.min(0.6, Math.max(0, dampingRatio)),
    decayPerSecond,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function impulseOf(pulse: ForcePulse): number {
  return (2 * pulse.amplitude * pulse.duration) / Math.PI;
}

function estimateMassSeed(samples: readonly TimedSample[], fps: number, pulse: ForcePulse): number {
  const afterPulse = pulse.start + pulse.duration + 1 / fps;
  const index = samples.findIndex((sample) => sample.t >= afterPulse);
  if (index <= 0 || index >= samples.length - 1) {
    return 1.4;
  }
  const velocity = (samples[index + 1].x - samples[index - 1].x) * fps * 0.5;
  const magnitude = Math.max(0.05, Math.abs(velocity));
  return clamp(impulseOf(pulse) / magnitude, 0.35, 6);
}

function simulateInverseModel(
  times: readonly number[],
  params: ParameterEstimate,
  pulse: ForcePulse,
  substeps = 6,
): number[] {
  if (times.length === 0) {
    return [];
  }
  const output = [0];
  let state = [0, 0];
  let t = times[0];
  const physics: PhysicsParams = {
    mass: params.mass,
    stiffness: params.stiffness,
    damping: params.damping,
    gravity: 0,
  };

  for (let sampleIndex = 1; sampleIndex < times.length; sampleIndex += 1) {
    const target = times[sampleIndex];
    const step = (target - t) / substeps;
    for (let substep = 0; substep < substeps; substep += 1) {
      state = rk4Step(state, t, step, (s, time) =>
        springCartDerivative(s, time, physics, (forceTime) => pulseForce(forceTime, pulse)),
      );
      t += step;
    }
    output.push(state[0]);
  }

  return output;
}

function evaluateCost(
  times: readonly number[],
  observed: readonly number[],
  theta: readonly number[],
  pulse: ForcePulse,
  scale: number,
): { cost: number; model: number[]; residuals: number[] } {
  const params = {
    mass: Math.exp(theta[0]),
    stiffness: Math.exp(theta[1]),
    damping: Math.exp(theta[2]),
  };
  const model = simulateInverseModel(times, params, pulse);
  const residuals = model.map((value, index) => (value - observed[index]) / scale);
  const cost = residuals.reduce((sum, residual) => sum + residual * residual, 0) / residuals.length;
  return { cost, model, residuals };
}

function computeJacobian(
  times: readonly number[],
  observed: readonly number[],
  theta: readonly number[],
  pulse: ForcePulse,
  scale: number,
  residualCount: number,
): number[][] {
  const epsilon = 1e-4;
  const baseModel = simulateInverseModel(times, {
    mass: Math.exp(theta[0]),
    stiffness: Math.exp(theta[1]),
    damping: Math.exp(theta[2]),
  }, pulse);
  const baseResiduals = baseModel.map((value, index) => (value - observed[index]) / scale);
  const jacobian: number[][] = Array.from({ length: residualCount }, () => [0, 0, 0]);

  for (let parameter = 0; parameter < 3; parameter += 1) {
    const shifted = [...theta];
    shifted[parameter] += epsilon;
    const shiftedModel = simulateInverseModel(times, {
      mass: Math.exp(shifted[0]),
      stiffness: Math.exp(shifted[1]),
      damping: Math.exp(shifted[2]),
    }, pulse);
    for (let row = 0; row < residualCount; row += 1) {
      const shiftedResidual = (shiftedModel[row] - observed[row]) / scale;
      jacobian[row][parameter] = (shiftedResidual - baseResiduals[row]) / epsilon;
    }
  }
  return jacobian;
}

function normalMatrix(jacobian: readonly number[][]): number[][] {
  const normal = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const row of jacobian) {
    for (let column = 0; column < 3; column += 1) {
      for (let inner = 0; inner < 3; inner += 1) {
        normal[column][inner] += row[column] * row[inner];
      }
    }
  }
  return normal;
}

function solve3(matrix: number[][], vector: number[]): number[] | null {
  const a = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) {
      if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) {
        pivot = row;
      }
    }
    if (Math.abs(a[pivot][column]) < 1e-13) {
      return null;
    }
    if (pivot !== column) {
      const temporary = a[column];
      a[column] = a[pivot];
      a[pivot] = temporary;
    }
    for (let row = column + 1; row < 3; row += 1) {
      const factor = a[row][column] / a[column][column];
      for (let item = column; item < 4; item += 1) {
        a[row][item] -= factor * a[column][item];
      }
    }
  }

  const x = [0, 0, 0];
  for (let row = 2; row >= 0; row -= 1) {
    let sum = a[row][3];
    for (let column = row + 1; column < 3; column += 1) {
      sum -= a[row][column] * x[column];
    }
    if (Math.abs(a[row][row]) < 1e-13) {
      return null;
    }
    x[row] = sum / a[row][row];
  }
  return x;
}

function inverse3(matrix: number[][]): number[][] | null {
  const columns: number[][] = [];
  for (let columnIndex = 0; columnIndex < 3; columnIndex += 1) {
    const unit = [0, 0, 0];
    unit[columnIndex] = 1;
    const column = solve3(matrix.map((row) => [...row]), unit);
    if (!column) {
      return null;
    }
    columns.push(column);
  }
  return [
    [columns[0][0], columns[1][0], columns[2][0]],
    [columns[0][1], columns[1][1], columns[2][1]],
    [columns[0][2], columns[1][2], columns[2][2]],
  ];
}

function estimateLogParameterSensitivity(
  times: readonly number[],
  observed: readonly number[],
  theta: readonly number[],
  pulse: ForcePulse,
  scale: number,
  cost: number,
): ParameterEstimate {
  const fallback = { mass: Number.POSITIVE_INFINITY, stiffness: Number.POSITIVE_INFINITY, damping: Number.POSITIVE_INFINITY };
  const sampleCount = observed.length;
  if (sampleCount <= 4) {
    return fallback;
  }
  const jacobian = computeJacobian(times, observed, theta, pulse, scale, sampleCount);
  const inverse = inverse3(normalMatrix(jacobian));
  if (!inverse) {
    return fallback;
  }
  const residualVariance = (cost * sampleCount) / (sampleCount - 3);
  return {
    mass: Math.sqrt(Math.max(0, inverse[0][0] * residualVariance)),
    stiffness: Math.sqrt(Math.max(0, inverse[1][1] * residualVariance)),
    damping: Math.sqrt(Math.max(0, inverse[2][2] * residualVariance)),
  };
}

function clampTheta(theta: number[]): number[] {
  return [
    clamp(theta[0], Math.log(0.08), Math.log(12)),
    clamp(theta[1], Math.log(0.5), Math.log(600)),
    clamp(theta[2], Math.log(0.005), Math.log(80)),
  ];
}

function refineWithLevenberg(
  samples: readonly TimedSample[],
  seed: ParameterEstimate,
  pulse: ForcePulse,
): {
  learned: ParameterEstimate;
  cost: number;
  rmse: number;
  relativeRmse: number;
  residualSamples: Array<{ t: number; observed: number; reconstructed: number }>;
  sensitivity: ParameterEstimate;
  optimizerPath: OptimizerPathEntry[];
  iterations: number;
  converged: boolean;
} {
  const times = samples.map((sample) => sample.t);
  const observed = samples.map((sample) => sample.x);
  const scale = Math.max(1e-6, ...observed.map((value) => Math.abs(value)));
  let theta = clampTheta([Math.log(seed.mass), Math.log(seed.stiffness), Math.log(seed.damping)]);
  let evaluation = evaluateCost(times, observed, theta, pulse, scale);
  const optimizerPath: OptimizerPathEntry[] = [{
    mass: Math.exp(theta[0]),
    stiffness: Math.exp(theta[1]),
    damping: Math.exp(theta[2]),
    cost: evaluation.cost,
    iteration: 0,
  }];
  let lambda = 1e-3;
  let iterations = 0;
  let converged = false;

  for (let iteration = 0; iteration < 42; iteration += 1) {
    iterations = iteration + 1;
    const epsilon = 1e-4;
    const jacobian: number[][] = evaluation.residuals.map(() => [0, 0, 0]);

    for (let parameter = 0; parameter < 3; parameter += 1) {
      const shifted = [...theta];
      shifted[parameter] += epsilon;
      const shiftedEvaluation = evaluateCost(times, observed, shifted, pulse, scale);
      for (let row = 0; row < evaluation.residuals.length; row += 1) {
        jacobian[row][parameter] = (shiftedEvaluation.residuals[row] - evaluation.residuals[row]) / epsilon;
      }
    }

    const normal = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const gradient = [0, 0, 0];
    for (let row = 0; row < evaluation.residuals.length; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        gradient[column] += jacobian[row][column] * evaluation.residuals[row];
        for (let inner = 0; inner < 3; inner += 1) {
          normal[column][inner] += jacobian[row][column] * jacobian[row][inner];
        }
      }
    }

    let accepted = false;
    let bestCandidateCost = evaluation.cost;
    for (let attempt = 0; attempt < 14; attempt += 1) {
      const damped = normal.map((row, rowIndex) =>
        row.map((value, columnIndex) =>
          rowIndex === columnIndex ? value + lambda * Math.max(value, 1e-8) : value,
        ),
      );
      const step = solve3(damped, gradient.map((value) => -value));
      if (!step || step.some((value) => !Number.isFinite(value))) {
        lambda *= 8;
        continue;
      }
      const stepNorm = Math.hypot(step[0], step[1], step[2]);
      if (stepNorm > 2.5) {
        const shrink = 2.5 / stepNorm;
        step[0] *= shrink;
        step[1] *= shrink;
        step[2] *= shrink;
      }
      const candidateTheta = clampTheta(theta.map((value, index) => value + step[index]));
      const candidateEvaluation = evaluateCost(times, observed, candidateTheta, pulse, scale);
      if (candidateEvaluation.cost < evaluation.cost) {
        const improvement = evaluation.cost - candidateEvaluation.cost;
        theta = candidateTheta;
        evaluation = candidateEvaluation;
        optimizerPath.push({
          mass: Math.exp(theta[0]),
          stiffness: Math.exp(theta[1]),
          damping: Math.exp(theta[2]),
          cost: evaluation.cost,
          iteration: iteration + 1,
        });
        bestCandidateCost = candidateEvaluation.cost;
        lambda = Math.max(1e-10, lambda / 5);
        accepted = true;
        if (improvement < 1e-12 || Math.hypot(step[0], step[1], step[2]) < 1e-7) {
          converged = true;
        }
        break;
      }
      lambda *= 6;
    }

    if (!accepted || converged || bestCandidateCost < 1e-13) {
      converged = converged || bestCandidateCost < 1e-13;
      break;
    }
  }

  const learned = {
    mass: Math.exp(theta[0]),
    stiffness: Math.exp(theta[1]),
    damping: Math.exp(theta[2]),
  };
  const rmse = Math.sqrt(evaluation.residuals.reduce((sum, residual) => sum + residual * residual, 0) / evaluation.residuals.length) * scale;
  const residualSamples = samples.map((sample, index) => ({
    t: sample.t,
    observed: sample.x,
    reconstructed: evaluation.model[index],
  }));

  return {
    learned,
    cost: evaluation.cost,
    rmse,
    relativeRmse: rmse / scale,
    residualSamples,
    sensitivity: estimateLogParameterSensitivity(times, observed, theta, pulse, scale, evaluation.cost),
    optimizerPath,
    iterations,
    converged,
  };
}

export function learnSpringDamper(
  samples: readonly TimedSample[],
  fps: number,
  pulse: ForcePulse = EXTRACTION_PULSE,
): InverseResult {
  const started = performance.now();
  const freeStart = pulse.start + pulse.duration;
  const freeSamples = samples.filter((sample) => sample.t >= freeStart - 1e-9);
  const analysisSamples = freeSamples.length >= 32 ? freeSamples : Array.from(samples);
  const values = analysisSamples.map((sample) => sample.x);
  const spectrum = computeSpectrum(values, fps);
  const fftHz = dominantSpectrumFrequency(spectrum);
  const autocorrelation = computeAutocorrelation(values, fps);
  const autocorrelationHz = autocorrelationFrequency(autocorrelation, fps);
  const combinedHz = autocorrelationHz
    ? autocorrelationHz * 0.68 + fftHz * 0.32
    : fftHz;
  const period = combinedHz > 0 ? 1 / combinedHz : 1;
  const extrema = findExtrema(analysisSamples, freeStart, period);
  const dampingEstimate = estimateDamping(extrema, combinedHz);
  const massSeed = estimateMassSeed(samples, fps, pulse);
  const omegaDamped = 2 * Math.PI * combinedHz;
  const zeta = dampingEstimate.dampingRatio;
  const omegaNatural = omegaDamped / Math.sqrt(Math.max(0.2, 1 - zeta * zeta));
  const seed: ParameterEstimate = {
    mass: massSeed,
    stiffness: clamp(massSeed * omegaNatural * omegaNatural, 0.5, 600),
    damping: clamp(massSeed * 2 * dampingEstimate.decayPerSecond, 0.005, 80),
  };

  const refinement = refineWithLevenberg(samples, seed, pulse);
  const computationMs = performance.now() - started;
  const reconstructionParams: PhysicsParams = {
    mass: refinement.learned.mass,
    stiffness: refinement.learned.stiffness,
    damping: refinement.learned.damping,
    gravity: 0,
  };
  const denseTruth = simulateSpringCartTruth(reconstructionParams, samples[samples.length - 1]?.t ?? EXTRACTION_DURATION_S, 1 / 240, pulse);
  const reconstruction = denseTruth.map((point) => ({ t: point.t, x: point.x }));

  return {
    seed,
    learned: refinement.learned,
    frequency: {
      fftHz,
      autocorrelationHz,
      combinedHz,
      dampingRatio: dampingEstimate.dampingRatio,
      decayPerSecond: dampingEstimate.decayPerSecond,
    },
    spectrum,
    autocorrelation,
    extrema,
    residualSamples: refinement.residualSamples,
    reconstruction,
    rmse: refinement.rmse,
    relativeRmse: refinement.relativeRmse,
    fitConfidence: computeFitConfidence(refinement.residualSamples),
    sensitivity: refinement.sensitivity,
    optimizerPath: refinement.optimizerPath,
    cost: refinement.cost,
    iterations: refinement.iterations,
    converged: refinement.converged,
    computationMs,
    method: 'FFT/autocorrelation seed + nonlinear least-squares trajectory fit',
  };
}

export function percentError(estimated: number, truth: number): number {
  return Math.abs((estimated - truth) / Math.max(1e-12, Math.abs(truth))) * 100;
}
