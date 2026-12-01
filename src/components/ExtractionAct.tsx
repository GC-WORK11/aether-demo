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
  learnSpringDamper,
  percentError,
  pulseForce,
  type InverseResult,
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

function formatError(estimated: number, truth: number): string {
  return `${percentError(estimated, truth).toFixed(2)}%`;
}

function ResultTable({ result, truth }: { result: InverseResult; truth: PhysicsParams }) {
  const rows = [
    {
      label: 'stiffness k',
      unit: 'N/m',
      learned: result.learned.stiffness,
      trueValue: truth.stiffness,
      digits: 2,
    },
    {
      label: 'damping c',
      unit: 'N·s/m',
      learned: result.learned.damping,
      trueValue: truth.damping,
      digits: 3,
    },
    {
      label: 'mass m',
      unit: 'kg',
      learned: result.learned.mass,
      trueValue: truth.mass,
      digits: 3,
    },
  ];

  return (
    <div className="result-table" data-testid="extraction-results">
      <div className="result-row result-head">
        <span>parameter</span>
        <span>learned</span>
        <span>true</span>
        <span>error</span>
      </div>
      {rows.map((row) => (
        <div className="result-row" key={row.label} data-parameter={row.label}>
          <span>{row.label}</span>
          <span>
            {row.learned.toFixed(row.digits)} <small>{row.unit}</small>
          </span>
          <span>
            {row.trueValue.toFixed(row.digits)} <small>{row.unit}</small>
          </span>
          <strong>{formatError(row.learned, row.trueValue)}</strong>
        </div>
      ))}
    </div>
  );
}

export function ExtractionAct() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [truth, setTruth] = useState<PhysicsParams>(() => randomHiddenParams());
  const [phase, setPhase] = useState<ExtractionPhase>('idle');
  const [capture, setCapture] = useState<Capture | null>(null);
  const [result, setResult] = useState<InverseResult | null>(null);
  const [progress, setProgress] = useState(0);
  const [runId, setRunId] = useState(0);
  const reducedMotion = usePrefersReducedMotion();

  const startObservation = useCallback(() => {
    setCapture(null);
    setResult(null);
    setProgress(0);
    setRunId((value) => value + 1);
    setPhase('observing');
  }, []);

  const resetHiddenMechanism = useCallback(() => {
    setTruth(randomHiddenParams());
    setCapture(null);
    setResult(null);
    setProgress(0);
    setPhase('idle');
  }, []);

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
        drawOscilloscope(ctx, metrics.width, metrics.height, measuredSamples);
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
      return `fit rmse ${(result.rmse * 1000).toFixed(2)} mm · computed in ${result.computationMs.toFixed(1)} ms`;
    }
    return 'the cart is at rest; the first impulse is part of the measurement';
  }, [phase, progress, result]);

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
        </div>

        <div className="instrument extraction-instrument">
          <canvas
            ref={canvasRef}
            className="mechanism-canvas extraction-canvas"
            role="img"
            aria-label="Hidden spring-cart extraction experiment"
            data-testid="extraction-canvas"
          />
          <div className="canvas-caption">
            <span>solid cart: observed mechanism</span>
            {phase === 'revealed' && <span>dashed cart: reconstruction</span>}
          </div>
        </div>
      </div>

      {result && (
        <div className="analysis-reveal" data-testid="analysis-reveal">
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
              <SpectrumPlot result={result} />
              <AutocorrelationPlot result={result} />
            </div>
            <ResultTable result={result} truth={truth} />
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
