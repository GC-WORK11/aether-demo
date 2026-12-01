import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearCanvas,
  drawMechanism,
  mechanismEndPoint,
  prepareContext,
} from '../canvas/draw';
import {
  MECHANISMS,
  rk4Step,
  type MechanismId,
  type PhysicsParams,
} from '../physics/mechanisms';

interface LiveMechanismCanvasProps {
  mechanism: MechanismId;
  params: PhysicsParams;
  paused?: boolean;
  timeScale?: number;
  className?: string;
  label: string;
  initialState?: number[];
  trailLength?: number;
  prewarmSeconds?: number;
  testId?: string;
}

interface SimulationMemory {
  mechanism: MechanismId;
  state: number[];
  t: number;
  trail: Array<{ x: number; y: number }>;
}

export function usePrefersReducedMotion(): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setMatches(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return matches;
}

export function LiveMechanismCanvas({
  mechanism,
  params,
  paused = false,
  timeScale = 1,
  className = '',
  label,
  initialState,
  trailLength = 150,
  prewarmSeconds = 0,
  testId,
}: LiveMechanismCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paramsRef = useRef(params);
  const simulationRef = useRef<SimulationMemory | null>(null);

  useEffect(() => {
    paramsRef.current = params;
  }, [params]);

  const createSimulation = useCallback((): SimulationMemory => {
    const definition = MECHANISMS[mechanism];
    const simulation: SimulationMemory = {
      mechanism,
      state: Array.from(initialState ?? definition.initialStateForParams?.(paramsRef.current) ?? definition.initialState),
      t: 0,
      trail: [],
    };

    const canvas = canvasRef.current;
    const fixedDt = 1 / 240;
    const prewarmSteps = Math.floor(Math.max(0, prewarmSeconds) / fixedDt);
    const metrics = canvas && prewarmSteps > 0 ? prepareContext(canvas).metrics : null;
    for (let step = 0; step < prewarmSteps; step += 1) {
      simulation.state = rk4Step(simulation.state, simulation.t, fixedDt, (s, time) =>
        definition.derivatives(s, time, paramsRef.current),
      );
      simulation.t += fixedDt;
      if (definition.resetCondition?.(simulation.state)) {
        simulation.state = Array.from(definition.initialStateForParams?.(paramsRef.current) ?? initialState ?? definition.initialState);
        simulation.t = 0;
        simulation.trail = [];
      }
      if (metrics) {
        const endpoint = mechanismEndPoint(mechanism, simulation.state, metrics.width, metrics.height, paramsRef.current);
        const lastPoint = simulation.trail[simulation.trail.length - 1];
        if (!lastPoint || Math.hypot(endpoint.x - lastPoint.x, endpoint.y - lastPoint.y) > 1.3) {
          simulation.trail.push(endpoint);
          if (simulation.trail.length > trailLength) {
            simulation.trail.shift();
          }
        }
      }
    }
    return simulation;
  }, [initialState, mechanism, prewarmSeconds, trailLength]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const simulation = simulationRef.current;
    if (!canvas || !simulation) {
      return;
    }
    const { ctx, metrics } = prepareContext(canvas);
    clearCanvas(ctx, metrics.width, metrics.height);
    drawMechanism(ctx, mechanism, simulation.state, metrics.width, metrics.height, simulation.trail, paramsRef.current);
    canvas.dataset.state = simulation.state.map((value) => value.toFixed(6)).join(',');
    canvas.dataset.time = simulation.t.toFixed(4);
  }, [mechanism]);

  useEffect(() => {
    simulationRef.current = createSimulation();
    draw();
  }, [createSimulation, draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }

    const definition = MECHANISMS[mechanism];
    if (!simulationRef.current || simulationRef.current.mechanism !== mechanism) {
      simulationRef.current = createSimulation();
    }

    let animationFrame = 0;
    let accumulator = 0;
    let lastTime = performance.now();
    const fixedDt = 1 / 240;

    const frame = (now: number) => {
      const simulation = simulationRef.current;
      if (!simulation) {
        return;
      }
      const elapsed = Math.min(0.06, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      accumulator += elapsed * timeScale;
      let iterations = 0;
      while (accumulator >= fixedDt && iterations < 24) {
        simulation.state = rk4Step(simulation.state, simulation.t, fixedDt, (s, time) =>
          definition.derivatives(s, time, paramsRef.current),
        );
        simulation.t += fixedDt;
        accumulator -= fixedDt;
        iterations += 1;
      }
      if (iterations === 24) {
        accumulator = 0;
      }
      if (definition.resetCondition?.(simulation.state)) {
        simulation.state = Array.from(definition.initialStateForParams?.(paramsRef.current) ?? initialState ?? definition.initialState);
        simulation.t = 0;
        simulation.trail = [];
      }

      const { metrics } = prepareContext(canvas);
      const endpoint = mechanismEndPoint(mechanism, simulation.state, metrics.width, metrics.height, paramsRef.current);
      const lastPoint = simulation.trail[simulation.trail.length - 1];
      if (!lastPoint || Math.hypot(endpoint.x - lastPoint.x, endpoint.y - lastPoint.y) > 1.3) {
        simulation.trail.push(endpoint);
        if (simulation.trail.length > trailLength) {
          simulation.trail.shift();
        }
      }

      draw();
      animationFrame = window.requestAnimationFrame(frame);
    };

    draw();
    if (paused) {
      const redraw = () => draw();
      window.addEventListener('resize', redraw);
      return () => window.removeEventListener('resize', redraw);
    }
    animationFrame = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [createSimulation, draw, mechanism, paused, timeScale, trailLength]);

  return (
    <canvas
      ref={canvasRef}
      className={`mechanism-canvas ${className}`}
      role="img"
      aria-label={label}
      data-testid={testId}
    />
  );
}
