import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cartGeometry,
  cartPosition,
  clearCanvas,
  drawSpringCart,
  prepareContext,
} from '../canvas/draw';
import { rk4Step, springCartDerivative, type PhysicsParams } from '../physics/mechanisms';
import {
  EXTRACTION_DURATION_S,
  EXTRACTION_FPS,
  EXTRACTION_PULSE,
  computeSpectrum,
  dominantSpectrumFrequency,
  learnSpringDamper,
  percentError,
  pulseForce,
  type InverseResult,
  type ParameterEstimate,
  type SpectrumBin,
  type TimedSample,
} from '../physics/inverse';
import { usePrefersReducedMotion } from './LiveMechanismCanvas';

type ExtractionPhase = 'idle' | 'observing' | 'revealed';

interface Capture {
  samples: TimedSample[];
  truth: Array<{ t: number; x: number; v: number }>;
  fps: number;
  pixelScale: number;
  width: number;
  height: number;
}

interface ConvergenceEntry {
  t: number;
  result: InverseResult;
}

function randomHiddenParams(): PhysicsParams {
  const random = Math.random;
  return {
    mass: 1.35 + random() * 0.95,
    stiffness: 34 + random() * 22,
    damping: 0.65 + random() * 1.05,
    gravity: 9.81,
  };
}

function drawOscilloscope(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  observed: readonly TimedSample[],
  reconstruction?: readonly TimedSample[],
  extrema?: readonly { t: number; amplitude: number }[],
  liveFrequencyHz?: number | null,
): void {
  if (observed.length < 2) {
    return;
  }
  const left = width * 0.12;
  const right = width * 0.88;
  const top = height * 0.105;
  const bottom = height * 0.34;
  const centerY = (top + bottom) / 2;
  const maxT = Math.max(EXTRACTION_DURATION_S, observed[observed.length - 1]?.t ?? 0);
  const maxX = Math.max(
    0.16,
    ...observed.map((sample) => Math.abs(sample.x)),
    ...(reconstruction ?? []).map((sample) => Math.abs(sample.x)),
  );
  const xFor = (t: number) => left + (t / maxT) * (right - left);
  const yFor = (x: number) => centerY - (x / maxX) * (bottom - top) * 0.42;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.11)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(left, centerY);
  ctx.lineTo(right, centerY);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(45, 41, 36, 0.07)';
  ctx.lineWidth = 1;
  for (let second = 1; second < maxT; second += 1) {
    const x = xFor(second);
    ctx.beginPath();
    ctx.moveTo(x, top + 4);
    ctx.lineTo(x, bottom - 4);
    ctx.stroke();
  }

  const latestT = observed[observed.length - 1]?.t ?? 0;
  if (!reconstruction && latestT < maxT) {
    const scanX = xFor(latestT);
    ctx.strokeStyle = 'rgba(196, 154, 81, 0.52)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(scanX, top + 2);
    ctx.lineTo(scanX, bottom - 2);
    ctx.stroke();
  }

  const drawSeries = (samples: readonly TimedSample[], color: string, lineWidth: number, dashed = false) => {
    if (samples.length < 2) {
      return;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashed ? [5, 6] : []);
    ctx.beginPath();
    samples.forEach((sample, index) => {
      const x = xFor(sample.t);
      const y = yFor(sample.x);
      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };

  if (reconstruction) {
    drawSeries(reconstruction, 'rgba(79, 111, 67, 0.78)', 2.2, true);
  }
  drawSeries(observed, 'rgba(217, 130, 91, 0.9)', 2.7);

  ctx.fillStyle = 'rgba(112, 139, 95, 0.62)';
  for (const sample of observed) {
    ctx.beginPath();
    ctx.arc(xFor(sample.t), yFor(sample.x), 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  if (extrema) {
    ctx.strokeStyle = 'rgba(196, 154, 81, 0.92)';
    ctx.lineWidth = 1.8;
    for (const extremum of extrema) {
      let nearest = observed[0];
      for (const sample of observed) {
        if (Math.abs(sample.t - extremum.t) < Math.abs(nearest.t - extremum.t)) {
          nearest = sample;
        }
      }
      const signedAmplitude = Math.sign(nearest.x || 1) * extremum.amplitude;
      ctx.beginPath();
      ctx.arc(xFor(extremum.t), yFor(signedAmplitude), 4.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  ctx.fillStyle = 'rgba(45, 41, 36, 0.45)';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillText('sampled position over time', left, top - 5);
  if (liveFrequencyHz !== undefined) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(79, 111, 67, 0.72)';
    const compactFrequencyLabel = width < 520;
    ctx.fillText(
      liveFrequencyHz && liveFrequencyHz > 0.05
        ? compactFrequencyLabel
          ? `${liveFrequencyHz.toFixed(2)} Hz forming`
          : `dominant frequency forming · ${liveFrequencyHz.toFixed(2)} Hz`
        : compactFrequencyLabel
          ? 'frequency forming'
          : 'dominant frequency forming',
      right,
      top - 5,
    );
    ctx.textAlign = 'left';
  }
  ctx.restore();
}

function interpolate(samples: readonly { t: number; x: number }[], t: number): number {
  if (samples.length === 0) {
    return 0;
  }
  if (t <= samples[0].t) {
    return samples[0].x;
  }
  const last = samples[samples.length - 1];
  if (t >= last.t) {
    return last.x;
  }
  const approximate = t * (samples.length - 1) / last.t;
  let index = Math.floor(approximate);
  if (index >= samples.length - 1) {
    index = samples.length - 2;
  }
  const a = samples[index];
  const b = samples[index + 1];
  if (t < a.t || t > b.t) {
    let low = 0;
    let high = samples.length - 1;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (samples[middle].t <= t) {
        low = middle;
      } else {
        high = middle;
      }
    }
    const left = samples[low];
    const right = samples[high];
    const amount = (t - left.t) / Math.max(1e-12, right.t - left.t);
    return left.x + (right.x - left.x) * amount;
  }
  const amount = (t - a.t) / Math.max(1e-12, b.t - a.t);
  return a.x + (b.x - a.x) * amount;
}

function SpectrumPlot({ result }: { result: InverseResult }) {
  const width = 280;
  const height = 104;
  const baseline = height - 18;
  const maxFrequency = 2.4;
  const bins = result.spectrum.filter((bin) => bin.frequency <= maxFrequency);
  const maxMagnitude = Math.max(1e-12, ...bins.map((bin) => bin.magnitude));
  const dominantX = (result.frequency.fftHz / maxFrequency) * width;

  return (
    <svg className="signal-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Measured frequency spectrum">
      <line x1="0" x2={width} y1={baseline} y2={baseline} className="plot-axis" />
      {bins.map((bin) => {
        const x = (bin.frequency / maxFrequency) * width;
        const magnitudeHeight = (bin.magnitude / maxMagnitude) * (baseline - 10);
        return (
          <line
            key={bin.frequency}
            x1={x}
            x2={x}
            y1={baseline}
            y2={baseline - magnitudeHeight}
            className="spectrum-stroke"
          />
        );
      })}
      <line x1={dominantX} x2={dominantX} y1="9" y2={baseline} className="dominant-frequency" />
      <text x={Math.min(width - 56, dominantX + 6)} y="16" className="plot-label">
        {result.frequency.fftHz.toFixed(2)} Hz
      </text>
    </svg>
  );
}

function ResidualPlot({ result }: { result: InverseResult }) {
  const width = 280;
  const height = 104;
  const left = 10;
  const right = width - 8;
  const top = 22;
  const bottom = height - 14;
  const centerY = (top + bottom) / 2;
  const samples = result.residualSamples;
  if (samples.length < 2) {
    return null;
  }
  const maxAbsMm = Math.max(
    0.5,
    ...samples.map((sample) => Math.abs((sample.observed - sample.reconstructed) * 1000)),
  );
  const xFor = (t: number) => left + (t / EXTRACTION_DURATION_S) * (right - left);
  const yFor = (residualMm: number) => centerY - (residualMm / maxAbsMm) * (bottom - top) * 0.46;
  const path = samples
    .map((sample, index) => {
      const residualMm = (sample.observed - sample.reconstructed) * 1000;
      return `${index === 0 ? 'M' : 'L'} ${xFor(sample.t).toFixed(2)} ${yFor(residualMm).toFixed(2)}`;
    })
    .join(' ');

  return (
    <svg className="signal-plot residual-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Observed minus reconstructed residual">
      <line x1={left} x2={right} y1={centerY} y2={centerY} className="plot-axis" />
      <line x1={left} x2={right} y1={yFor(result.rmse * 1000)} y2={yFor(result.rmse * 1000)} className="plot-axis faint-axis" />
      <line x1={left} x2={right} y1={yFor(-result.rmse * 1000)} y2={yFor(-result.rmse * 1000)} className="plot-axis faint-axis" />
      <path d={path} className="residual-stroke" />
      <text x={left} y="14" className="plot-label">
        residual · observed − reconstructed
      </text>
      <text x={right} y="14" textAnchor="end" className="plot-label">
        rmse {(result.rmse * 1000).toFixed(2)} mm
      </text>
      <text x={left} y={height - 2} className="plot-label tiny-label">
        ±{(maxAbsMm).toFixed(1)} mm full scale
      </text>
    </svg>
  );
}

function FitTracePlot({ result }: { result: InverseResult }) {
  const width = 280;
  const height = 104;
  const left = 10;
  const right = width - 8;
  const top = 23;
  const bottom = height - 14;
  const centerY = (top + bottom) / 2;
  const samples = result.residualSamples;
  if (samples.length < 2) {
    return null;
  }
  const maxAbsMm = Math.max(
    1,
    ...samples.flatMap((sample) => [Math.abs(sample.observed) * 1000, Math.abs(sample.reconstructed) * 1000]),
  );
  const xFor = (t: number) => left + (t / EXTRACTION_DURATION_S) * (right - left);
  const yFor = (meters: number) => centerY - ((meters * 1000) / maxAbsMm) * (bottom - top) * 0.46;
  const traceFor = (key: 'observed' | 'reconstructed') =>
    samples
      .map((sample, index) => `${index === 0 ? 'M' : 'L'} ${xFor(sample.t).toFixed(2)} ${yFor(sample[key]).toFixed(2)}`)
      .join(' ');

  return (
    <svg className="signal-plot fit-trace-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Observed and reconstructed displacement traces">
      <line x1={left} x2={right} y1={centerY} y2={centerY} className="plot-axis" />
      <path d={traceFor('observed')} className="observed-trace" />
      <path d={traceFor('reconstructed')} className="reconstruction-trace" />
      <text x={left} y="14" className="plot-label">
        displacement · observed / reconstruction
      </text>
      <text x={right} y="14" textAnchor="end" className="plot-label">
        ±{maxAbsMm.toFixed(0)} mm
      </text>
      <text x={left} y={height - 2} className="plot-label tiny-label">
        solid observed · dashed reconstructed
      </text>
    </svg>
  );
}

function AutocorrelationPlot({ result }: { result: InverseResult }) {
  const width = 280;
  const height = 104;
  const centerY = height * 0.52;
  const points = result.autocorrelation.filter((point) => point.lagSeconds <= 2.4);
  const path = points
    .map((point, index) => {
      const x = (point.lagSeconds / 2.4) * width;
      const y = centerY - point.value * height * 0.36;
      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(' ');

  return (
    <svg className="signal-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Measured autocorrelation">
      <line x1="0" x2={width} y1={centerY} y2={centerY} className="plot-axis" />
      <path d={path} className="autocorrelation-stroke" />
      <text x="8" y="16" className="plot-label">
        autocorrelation
      </text>
    </svg>
  );
}

function LiveSpectrumPlot({ spectrum, dominantHz }: { spectrum: readonly SpectrumBin[]; dominantHz: number | null }) {
  const width = 260;
  const height = 58;
  const left = 6;
  const right = width - 6;
  const bottom = height - 10;
  const top = 8;
  const bins = spectrum.filter((bin) => bin.frequency >= 0.12 && bin.frequency <= 4).slice(0, 72);
  const maxMagnitude = Math.max(...bins.map((bin) => bin.magnitude), 1e-9);
  if (bins.length < 4) {
    return null;
  }
  const xFor = (frequency: number) => left + ((frequency - 0.12) / 3.88) * (right - left);
  return (
    <svg className="live-spectrum-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Live frequency spectrum forming">
      <line x1={left} x2={right} y1={bottom} y2={bottom} className="plot-axis" />
      {bins.map((bin) => {
        const x = xFor(bin.frequency);
        const barHeight = Math.max(1, (bin.magnitude / maxMagnitude) * (bottom - top));
        return (
          <line
            key={bin.frequency}
            x1={x}
            x2={x}
            y1={bottom}
            y2={bottom - barHeight}
            className="live-spectrum-bar"
          />
        );
      })}
      {dominantHz && dominantHz > 0.05 && (
        <line x1={xFor(dominantHz)} x2={xFor(dominantHz)} y1={top - 2} y2={bottom} className="dominant-frequency" />
      )}
      <text x={left} y={height - 1} className="plot-label tiny-label">
        frequency spectrum forming
      </text>
    </svg>
  );
}

function clampedErrorPercent(learned: number, truth: number): number {
  return Math.min(100, Math.max(0.1, percentError(learned, truth)));
}

function LiveConvergencePlot({ entries, truth }: { entries: readonly ConvergenceEntry[]; truth: PhysicsParams }) {
  const width = 260;
  const height = 58;
  const left = 10;
  const right = width - 8;
  const top = 10;
  const bottom = height - 13;
  const logMin = Math.log10(0.1);
  const logMax = Math.log10(100);
  const yFor = (error: number) => {
    const amount = (Math.log10(error) - logMin) / (logMax - logMin);
    return bottom - amount * (bottom - top);
  };
  const xFor = (t: number) => left + (t / EXTRACTION_DURATION_S) * (right - left);
  const series = [
    { key: 'stiffness' as const, label: 'k', className: 'convergence-stiffness' },
    { key: 'damping' as const, label: 'c', className: 'convergence-damping' },
    { key: 'mass' as const, label: 'm', className: 'convergence-mass' },
  ];

  return (
    <svg className="live-convergence-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Live parameter error convergence">
      {[100, 10, 1, 0.1].map((error) => (
        <line key={error} x1={left} x2={right} y1={yFor(error)} y2={yFor(error)} className="plot-axis faint-axis" />
      ))}
      {entries.length === 0 ? (
        <text x={left} y={(top + bottom) / 2 + 2} className="plot-label tiny-label">
          error convergence forming
        </text>
      ) : (
        series.map((item, index) => {
          const path = entries
            .map((entry, entryIndex) => {
              const x = xFor(entry.t);
              const y = yFor(clampedErrorPercent(entry.result.learned[item.key], truth[item.key]));
              return `${entryIndex === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
            })
            .join(' ');
          const finalEntry = entries[entries.length - 1];
          const finalY = yFor(clampedErrorPercent(finalEntry.result.learned[item.key], truth[item.key]));
          return (
            <g key={item.key}>
              <path d={path} className={`convergence-line live-convergence-line ${item.className}`} />
              <circle cx={xFor(finalEntry.t)} cy={finalY} r="2.4" className={`convergence-dot ${item.className}`} />
              <text x={width - 34 + index * 11} y="9" className="plot-label tiny-label">
                {item.label}
              </text>
            </g>
          );
        })
      )}
      <text x={left} y={height - 1} className="plot-label tiny-label">
        error convergence · log scale
      </text>
    </svg>
  );
}

function ConvergencePlot({ entries, truth }: { entries: readonly ConvergenceEntry[]; truth: PhysicsParams }) {
  const width = 280;
  const height = 104;
  const left = 10;
  const right = width - 8;
  const top = 25;
  const bottom = height - 14;
  if (entries.length < 2) {
    return null;
  }

  const errorFor = (entry: ConvergenceEntry, key: 'mass' | 'stiffness' | 'damping') =>
    Math.min(100, Math.max(0.1, percentError(entry.result.learned[key], truth[key])));
  const yFor = (error: number) => {
    const logMin = Math.log10(0.1);
    const logMax = Math.log10(100);
    const amount = (Math.log10(error) - logMin) / (logMax - logMin);
    return bottom - amount * (bottom - top);
  };
  const xFor = (t: number) => left + (t / EXTRACTION_DURATION_S) * (right - left);
  const series = [
    { key: 'stiffness' as const, label: 'k', className: 'convergence-stiffness' },
    { key: 'damping' as const, label: 'c', className: 'convergence-damping' },
    { key: 'mass' as const, label: 'm', className: 'convergence-mass' },
  ];

  return (
    <svg className="signal-plot convergence-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Parameter error convergence">
      {[100, 10, 1, 0.1].map((error) => (
        <g key={error}>
          <line x1={left} x2={right} y1={yFor(error)} y2={yFor(error)} className="plot-axis faint-axis" />
          <text x={left} y={yFor(error) - 2} className="plot-label tiny-label">
            {error}%
          </text>
        </g>
      ))}
      {series.map((item) => {
        const path = entries
          .map((entry, index) => {
            const x = xFor(entry.t);
            const y = yFor(errorFor(entry, item.key));
            return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
          })
          .join(' ');
        const finalEntry = entries[entries.length - 1];
        return (
          <g key={item.key}>
            <path d={path} className={`convergence-line ${item.className}`} />
            <circle
              cx={xFor(finalEntry.t)}
              cy={yFor(errorFor(finalEntry, item.key))}
              r="3"
              className={`convergence-dot ${item.className}`}
            />
            <text x={width - 30 + series.indexOf(item) * 10} y="14" className="plot-label">
              {item.label}
            </text>
          </g>
        );
      })}
      <text x={left} y="14" className="plot-label">
        live error convergence
      </text>
    </svg>
  );
}

function formatError(estimated: number, truth: number): string {
  return `${percentError(estimated, truth).toFixed(2)}%`;
}

function formatSensitivity(value: number): string {
  return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : 'unbounded';
}

function ResultTable({
  estimates,
  sensitivity,
  truth,
  revealProgress,
  replayStep,
  replaySteps,
}: {
  estimates: ParameterEstimate;
  sensitivity: ParameterEstimate;
  truth: PhysicsParams;
  revealProgress: number;
  replayStep: number;
  replaySteps: number;
}) {
  const rows = [
    {
      key: 'stiffness' as const,
      label: 'stiffness k',
      unit: 'N/m',
      learned: estimates.stiffness,
      trueValue: truth.stiffness,
      digits: 2,
    },
    {
      key: 'damping' as const,
      label: 'damping c',
      unit: 'N·s/m',
      learned: estimates.damping,
      trueValue: truth.damping,
      digits: 3,
    },
    {
      key: 'mass' as const,
      label: 'mass m',
      unit: 'kg',
      learned: estimates.mass,
      trueValue: truth.mass,
      digits: 3,
    },
  ];

  return (
    <div className="result-table" data-testid="extraction-results">
      <small className="settle-note">
        {revealProgress >= 1 ? 'final fit' : `replaying optimizer path · ${replayStep}/${replaySteps}`}
      </small>
      <div className="result-row result-head">
        <span>parameter</span>
        <span>learned</span>
        <span>true</span>
        <span>error</span>
      </div>
      {rows.map((row) => {
        const settled = revealProgress >= 1;
        const shownLearned = row.learned;
        return (
          <div className="result-row" key={row.label} data-parameter={row.label}>
            <span>{row.label}</span>
            <span>
              {shownLearned.toFixed(row.digits)} <small>{row.unit}</small>
              {settled && <small className="sensitivity-note">±{formatSensitivity(sensitivity[row.key])} local</small>}
            </span>
            <span>
              {row.trueValue.toFixed(row.digits)} <small>{row.unit}</small>
            </span>
            <strong>{formatError(shownLearned, row.trueValue)}</strong>
          </div>
        );
      })}
    </div>
  );
}

function formatFitConfidence(value: number): string {
  const percent = value * 100;
  return percent >= 99.995 ? '>99.99%' : `${percent.toFixed(2)}%`;
}

function DerivedMetrics({ result }: { result: InverseResult }) {
  const learnedNaturalHz = Math.sqrt(result.learned.stiffness / result.learned.mass) / (2 * Math.PI);
  const learnedDampingRatio = result.learned.damping / (2 * Math.sqrt(result.learned.stiffness * result.learned.mass));
  const metrics = [
    {
      key: 'measured-frequency',
      label: 'measured frequency',
      value: `${result.frequency.combinedHz.toFixed(3)} Hz`,
      note: 'decaying oscillation',
    },
    {
      key: 'natural-frequency',
      label: 'natural frequency',
      value: `${learnedNaturalHz.toFixed(3)} Hz`,
      note: 'undamped equivalent',
    },
    {
      key: 'damping-ratio',
      label: 'damping ratio ζ',
      value: learnedDampingRatio.toFixed(4),
      note: 'c / 2√km',
    },
    {
      key: 'fit-confidence',
      label: 'fit confidence',
      value: formatFitConfidence(result.fitConfidence),
      note: '1 − mse / variance',
    },
  ];

  return (
    <div className="derived-metrics" data-testid="derived-metrics">
      {metrics.map((metric) => (
        <div className="derived-metric" data-metric={metric.key} key={metric.key}>
          <span>{metric.label}</span>
          <strong>{metric.value}</strong>
          <small>{metric.note}</small>
        </div>
      ))}
      <p className="optimizer-note">
        nonlinear refinement · {result.iterations} iterations ·{' '}
        {result.converged ? 'converged' : 'iteration limit'} · {result.computationMs.toFixed(1)} ms
      </p>
      <p className="optimizer-note sensitivity-definition">
        ± sensitivities are local 1σ in log parameters, from the final Jacobian
      </p>
    </div>
  );
}

export function ExtractionAct() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysisRef = useRef<HTMLDivElement | null>(null);
  const [truth, setTruth] = useState<PhysicsParams>(() => randomHiddenParams());
  const [phase, setPhase] = useState<ExtractionPhase>('idle');
  const [capture, setCapture] = useState<Capture | null>(null);
  const [result, setResult] = useState<InverseResult | null>(null);
  const [progress, setProgress] = useState(0);
  const [runId, setRunId] = useState(0);
  const [convergence, setConvergence] = useState<ConvergenceEntry[]>([]);
  const [liveFrequency, setLiveFrequency] = useState<number | null>(null);
  const [liveSpectrum, setLiveSpectrum] = useState<SpectrumBin[]>([]);
  const [revealProgress, setRevealProgress] = useState(0);
  const reducedMotion = usePrefersReducedMotion();

  const startObservation = useCallback(() => {
    setCapture(null);
    setResult(null);
    setProgress(0);
    setConvergence([]);
    setLiveFrequency(null);
    setLiveSpectrum([]);
    setRevealProgress(0);
    setRunId((value) => value + 1);
    setPhase('observing');
    window.setTimeout(() => {
      const canvas = canvasRef.current;
      const instrument = canvas?.closest('.extraction-instrument');
      const rect = (instrument ?? canvas)?.getBoundingClientRect();
      if (!canvas || !rect) {
        return;
      }
      const needsScroll = rect.bottom > window.innerHeight - 16 || rect.top < 16;
      if (needsScroll) {
        canvas.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      }
    }, 60);
  }, [reducedMotion]);

  const resetHiddenMechanism = useCallback(() => {
    setTruth(randomHiddenParams());
    setCapture(null);
    setResult(null);
    setProgress(0);
    setConvergence([]);
    setLiveFrequency(null);
    setLiveSpectrum([]);
    setRevealProgress(0);
    setPhase('idle');
  }, []);

  useEffect(() => {
    if (!result) {
      setRevealProgress(0);
      return undefined;
    }
    const scrollTimeout = window.setTimeout(() => {
      const element = analysisRef.current;
      if (!element) {
        return;
      }
      const rect = element.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.32 || rect.bottom < 0) {
        element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      }
    }, 80);
    if (reducedMotion) {
      setRevealProgress(1);
      return () => window.clearTimeout(scrollTimeout);
    }
    setRevealProgress(0);
    let animationFrame = 0;
    const started = performance.now();
    const durationMs = Math.min(2200, 620 + result.optimizerPath.length * 180);
    const frame = (now: number) => {
      const linear = Math.min(1, (now - started) / durationMs);
      setRevealProgress(linear);
      if (linear < 1) {
        animationFrame = window.requestAnimationFrame(frame);
      }
    };
    animationFrame = window.requestAnimationFrame(frame);
    return () => {
      window.clearTimeout(scrollTimeout);
      window.cancelAnimationFrame(animationFrame);
    };
  }, [result, reducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }

    let animationFrame = 0;
    const drawStatic = () => {
      const { ctx, metrics } = prepareContext(canvas);
      clearCanvas(ctx, metrics.width, metrics.height);
      drawSpringCart(ctx, 0, metrics.width, metrics.height, {
        label: 'hidden spring-cart',
      });
      canvas.dataset.phase = phase;
    };

    if (phase === 'idle') {
      drawStatic();
      const resize = () => drawStatic();
      window.addEventListener('resize', resize);
      return () => window.removeEventListener('resize', resize);
    }

    if (phase === 'observing') {
      const fixedDt = 1 / 240;
      const sampleEvery = Math.round(240 / EXTRACTION_FPS);
      let state = [0, 0];
      let t = 0;
      let stepIndex = 0;
      let lastTime = performance.now();
      let accumulator = 0;
      let completed = false;
      let lastProgressUpdate = 0;
      const truthDense: Array<{ t: number; x: number; v: number }> = [{ t: 0, x: 0, v: 0 }];
      const measuredSamples: TimedSample[] = [];
      const trail: Array<{ x: number; y: number }> = [];
      let nextEstimateAt = 0.85;
      let currentLiveFrequency: number | null = null;
      let lastSpectrumSampleCount = 0;
      const rect = canvas.getBoundingClientRect();
      const initialGeometry = cartGeometry(rect.width, rect.height);
      const referenceX = initialGeometry.equilibriumX;
      const pixelScale = initialGeometry.scale;

      const pushSample = (x: number) => {
        const pixel = Math.round(referenceX + x * pixelScale);
        measuredSamples.push({ t, x: (pixel - referenceX) / pixelScale });
      };
      pushSample(0);

      const frame = (now: number) => {
        const elapsed = Math.min(0.06, Math.max(0, (now - lastTime) / 1000));
        lastTime = now;
        accumulator += elapsed;

        while (accumulator >= fixedDt && t < EXTRACTION_DURATION_S && !completed) {
          state = rk4Step(state, t, fixedDt, (s, time) =>
            springCartDerivative(s, time, truth, (forceTime) => pulseForce(forceTime, EXTRACTION_PULSE)),
          );
          t += fixedDt;
          stepIndex += 1;
          truthDense.push({ t, x: state[0], v: state[1] });
          if (stepIndex % sampleEvery === 0 && t <= EXTRACTION_DURATION_S + fixedDt * 0.5) {
            pushSample(state[0]);
          }
          accumulator -= fixedDt;
        }

        if (measuredSamples.length >= 24 && measuredSamples.length !== lastSpectrumSampleCount) {
          lastSpectrumSampleCount = measuredSamples.length;
          const spectrum = computeSpectrum(measuredSamples.map((sample) => sample.x), EXTRACTION_FPS);
          currentLiveFrequency = dominantSpectrumFrequency(spectrum);
          setLiveFrequency(currentLiveFrequency);
          if (measuredSamples.length % 4 === 0) {
            setLiveSpectrum(spectrum);
          }
        }

        if (t >= nextEstimateAt && measuredSamples.length >= 26 && !completed) {
          const partial = learnSpringDamper(
            measuredSamples.map((sample) => ({ ...sample })),
            EXTRACTION_FPS,
            EXTRACTION_PULSE,
          );
          setConvergence((entries) => [...entries, { t, result: partial }]);
          nextEstimateAt += 0.75;
        }

        const { ctx, metrics } = prepareContext(canvas);
        clearCanvas(ctx, metrics.width, metrics.height);
        const geometry = cartGeometry(metrics.width, metrics.height);
        const cart = cartPosition(state[0], metrics.width, metrics.height);
        const lastTrailPoint = trail[trail.length - 1];
        if (!lastTrailPoint || Math.abs(cart.x - lastTrailPoint.x) > 1.2) {
          trail.push({ x: cart.x, y: cart.y });
          if (trail.length > 130) {
            trail.shift();
          }
        }
        const samplePoints = measuredSamples.map((sample, index) => ({
          x: geometry.equilibriumX + sample.x * geometry.scale,
          y: geometry.railY + Math.max(42, metrics.height * 0.11),
          active: index === measuredSamples.length - 1,
        }));
        drawSpringCart(ctx, state[0], metrics.width, metrics.height, {
          trail,
          samplePoints,
          impulseAlpha: pulseForce(t, EXTRACTION_PULSE) / EXTRACTION_PULSE.amplitude,
        });
        drawOscilloscope(ctx, metrics.width, metrics.height, measuredSamples, undefined, undefined, currentLiveFrequency);
        canvas.dataset.phase = phase;
        canvas.dataset.time = t.toFixed(4);
        canvas.dataset.sampleCount = String(measuredSamples.length);

        if (now - lastProgressUpdate > 120) {
          setProgress(Math.min(1, t / EXTRACTION_DURATION_S));
          lastProgressUpdate = now;
        }

        if (t >= EXTRACTION_DURATION_S && !completed) {
          completed = true;
          setProgress(1);
          const finishedCapture: Capture = {
            samples: measuredSamples,
            truth: truthDense,
            fps: EXTRACTION_FPS,
            pixelScale,
            width: rect.width,
            height: rect.height,
          };
          const inverse = learnSpringDamper(measuredSamples, EXTRACTION_FPS, EXTRACTION_PULSE);
          setConvergence((entries) => [...entries.filter((entry) => entry.t < EXTRACTION_DURATION_S - 0.2), { t, result: inverse }]);
          setLiveFrequency(inverse.frequency.combinedHz);
          setLiveSpectrum(inverse.spectrum);
          setCapture(finishedCapture);
          setResult(inverse);
          setPhase('revealed');
          return;
        }

        animationFrame = window.requestAnimationFrame(frame);
      };

      animationFrame = window.requestAnimationFrame(frame);
      return () => window.cancelAnimationFrame(animationFrame);
    }

    if (phase === 'revealed' && capture && result) {
      const started = performance.now();
      const playbackScale = reducedMotion ? 0.42 : 1;
      const drawReplay = (now: number) => {
        const elapsed = ((now - started) / 1000) * playbackScale;
        const loopT = reducedMotion ? 1.18 : elapsed % EXTRACTION_DURATION_S;
        const truthX = interpolate(capture.truth, loopT);
        const reconstructionX = interpolate(result.reconstruction, loopT);
        const { ctx, metrics } = prepareContext(canvas);
        clearCanvas(ctx, metrics.width, metrics.height);
        const geometry = cartGeometry(metrics.width, metrics.height);
        const samplePoints = capture.samples.map((sample) => ({
          x: geometry.equilibriumX + sample.x * geometry.scale,
          y: geometry.railY + Math.max(42, metrics.height * 0.11),
          active: false,
        }));
        drawSpringCart(ctx, truthX, metrics.width, metrics.height, {
          reconstructionX,
          samplePoints,
        });
        drawOscilloscope(ctx, metrics.width, metrics.height, capture.samples, result.reconstruction, result.extrema);
        canvas.dataset.phase = phase;
        canvas.dataset.time = loopT.toFixed(4);
        canvas.dataset.reconstructionX = reconstructionX.toFixed(6);
        canvas.dataset.truthX = truthX.toFixed(6);
        if (!reducedMotion) {
          animationFrame = window.requestAnimationFrame(drawReplay);
        }
      };
      animationFrame = window.requestAnimationFrame(drawReplay);
      return () => window.cancelAnimationFrame(animationFrame);
    }

    return undefined;
  }, [capture, phase, result, runId, truth, reducedMotion]);

  const statusText = useMemo(() => {
    if (phase === 'observing') {
      return `sampling rendered positions · ${Math.round(progress * EXTRACTION_DURATION_S * 10) / 10}s of ${EXTRACTION_DURATION_S}s`;
    }
    if (phase === 'revealed' && result) {
      if (revealProgress < 1) {
        return 'settling final fit · replaying optimizer path';
      }
      return `fit rmse ${(result.rmse * 1000).toFixed(2)} mm · computed in ${result.computationMs.toFixed(1)} ms`;
    }
    return 'the cart is at rest; the first impulse is part of the measurement';
  }, [phase, progress, result, revealProgress]);
  const latestEstimate = convergence[convergence.length - 1];
  const optimizerPlayback = result?.optimizerPath.slice(0, -1) ?? [];
  const playbackIndex = Math.min(Math.max(optimizerPlayback.length - 1, 0), Math.floor(revealProgress * optimizerPlayback.length));
  const tableEstimates = revealProgress < 1 && optimizerPlayback.length > 0 ? optimizerPlayback[playbackIndex] : result?.learned;
  const revealSettled = revealProgress >= 1;

  return (
    <section className="act extraction-act" aria-labelledby="extraction-title">
      <div className="act-heading">
        <span className="act-number">ii</span>
        <div>
          <p className="eyebrow">extraction</p>
          <h2 id="extraction-title">Motion, read backward.</h2>
        </div>
      </div>

      <div className="extraction-grid">
        <div className="extraction-copy">
          <p>
            A hidden spring-cart receives one calibrated impulse. The extractor sees only the
            pixel positions sampled from the rendered motion, then fits mass, stiffness, and
            damping in this browser.
          </p>
          <p className="quiet-note">
            The impulse matters: passive oscillation alone determines ratios such as k/m, not
            absolute mass.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="primary-action"
              onClick={startObservation}
              disabled={phase === 'observing'}
              data-testid="watch-learn-button"
            >
              {phase === 'observing' ? 'watching' : phase === 'revealed' ? 'observe again' : 'watch and learn'}
            </button>
            <button type="button" className="text-action" onClick={resetHiddenMechanism} disabled={phase === 'observing'}>
              new hidden mechanism
            </button>
          </div>
          <div className="progress-line" aria-hidden="true">
            <span style={{ inlineSize: `${progress * 100}%` }} />
          </div>
          <p className="status-line" data-testid="extraction-status">{statusText}</p>
          {phase === 'observing' && (
            <div className="live-estimates" data-testid="live-estimates">
              <span>{liveFrequency && liveFrequency > 0.05 ? `${liveFrequency.toFixed(2)} Hz` : 'frequency forming'}</span>
              {latestEstimate ? (
                <>
                  <span>k error {formatError(latestEstimate.result.learned.stiffness, truth.stiffness)}</span>
                  <span>c error {formatError(latestEstimate.result.learned.damping, truth.damping)}</span>
                  <span>m error {formatError(latestEstimate.result.learned.mass, truth.mass)}</span>
                </>
              ) : (
                <span>estimates appear after the impulse rings</span>
              )}
            </div>
          )}
        </div>

        <div className={`instrument extraction-instrument ${phase === 'observing' ? 'is-observing' : ''}`}>
          <canvas
            ref={canvasRef}
            className="mechanism-canvas extraction-canvas"
            role="img"
            aria-label="Hidden spring-cart extraction experiment"
            data-testid="extraction-canvas"
          />
          {phase === 'observing' && (
            <div className="observation-readout" data-testid="observation-readout">
              <div className="instrument-live-spectrum">
                <LiveSpectrumPlot spectrum={liveSpectrum} dominantHz={liveFrequency} />
              </div>
              <div className="instrument-live-convergence">
                <LiveConvergencePlot entries={convergence} truth={truth} />
              </div>
            </div>
          )}
          <div className="canvas-caption">
            <span>solid cart: observed mechanism</span>
            {phase === 'revealed' && <span>dashed cart: reconstruction</span>}
          </div>
        </div>
      </div>

      {result && (
        <div
          className={`analysis-reveal ${revealSettled ? 'is-settled' : 'is-settling'}`}
          ref={analysisRef}
          data-testid="analysis-reveal"
          data-settled={revealSettled ? 'true' : 'false'}
        >
          <div className="analysis-intro">
            <p className="eyebrow">inverse dynamics</p>
            <h3>What the four seconds contained.</h3>
            <p>
              {result.method}. The seed came from the measured oscillation at{' '}
              {result.frequency.combinedHz.toFixed(3)} Hz; the final fit used the calibrated force
              history and all {result.residualSamples.length} rendered-position samples.
            </p>
          </div>
          <div className="analysis-grid">
            <div className="plot-pair">
              <FitTracePlot result={result} />
              <SpectrumPlot result={result} />
              <AutocorrelationPlot result={result} />
              <ConvergencePlot entries={convergence} truth={truth} />
            </div>
            <div className="result-side">
              <ResultTable
                estimates={tableEstimates ?? result.learned}
                sensitivity={result.sensitivity}
                truth={truth}
                revealProgress={revealProgress}
                replayStep={revealProgress < 1 ? playbackIndex + 1 : result.optimizerPath.length}
                replaySteps={result.optimizerPath.length}
              />
              <DerivedMetrics result={result} />
              <ResidualPlot result={result} />
            </div>
          </div>
          <p className="quiet-note reference-note">
            These percentages are for this idealized browser experiment. In the full video pipeline,
            AETHER currently reports 1.4% to 11.1% error on four ground-truth motions.
          </p>
        </div>
      )}
    </section>
  );
}
