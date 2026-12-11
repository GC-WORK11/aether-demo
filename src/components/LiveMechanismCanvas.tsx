import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cartPosition,
  cartPolePositions,
  clearCanvas,
  coupledPositions,
  doublePendulumPositions,
  drawMechanism,
  drawPhasePortrait,
  mechanismEndPoint,
  pendulumPosition,
  phaseCoordinate,
  prepareContext,
  suspensionPosition,
  type EnergySample,
  type PhaseSample,
} from '../canvas/draw';
import {
  DOUBLE_PENDULUM_LENGTHS_M,
  MECHANISMS,
  mechanicalEnergyParts,
  rk4Step,
  type MechanismId,
  type PhysicsParams,
} from '../physics/mechanisms';
import { playClayTick } from '../audio/clayTick';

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
  interactive?: boolean;
  showPhase?: boolean;
  soundEnabled?: boolean;
}

interface SimulationMemory {
  mechanism: MechanismId;
  state: number[];
  t: number;
  trail: Array<{ x: number; y: number }>;
  phaseTrail: PhaseSample[];
  energyTrail: EnergySample[];
}

interface DragTarget {
  mechanism: MechanismId;
  part?: 'first' | 'second';
}

type DragValue = number | { theta1: number; theta2: number };

interface ActiveDrag {
  target: DragTarget;
  pointerId: number;
  lastValue: DragValue;
  lastTime: number;
  velocity: number;
  offset: number;
  lastPoint: CanvasPoint;
  pointVelocity: CanvasPoint;
}

interface CanvasPoint {
  x: number;
  y: number;
}

const INTERACTIVE_MECHANISMS = new Set<MechanismId>([
  'spring-cart',
  'pendulum',
  'double-pendulum',
  'cart-pole',
  'coupled-oscillators',
  'suspension',
]);

export function supportsDirectManipulation(mechanism: MechanismId): boolean {
  return INTERACTIVE_MECHANISMS.has(mechanism);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function distance(a: CanvasPoint, b: CanvasPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function interactionHitTest(
  mechanism: MechanismId,
  state: readonly number[],
  width: number,
  height: number,
  params: PhysicsParams,
  point: CanvasPoint,
): DragTarget | null {
  if (!supportsDirectManipulation(mechanism)) {
    return null;
  }
  if (mechanism === 'spring-cart') {
    const cart = cartPosition(state[0], width, height);
    return Math.abs(point.x - cart.x) < 58 && Math.abs(point.y - cart.y) < 48 ? { mechanism } : null;
  }
  if (mechanism === 'pendulum') {
    const pendulum = pendulumPosition(state[0], width, height, params.length);
    return distance(point, { x: pendulum.bobX, y: pendulum.bobY }) < Math.max(34, height * 0.075) ? { mechanism } : null;
  }
  if (mechanism === 'cart-pole') {
    const cartPole = cartPolePositions(state, width, height, params.length);
    return distance(point, { x: cartPole.endX, y: cartPole.endY }) < Math.max(40, height * 0.08) ? { mechanism } : null;
  }
  if (mechanism === 'coupled-oscillators') {
    const coupled = coupledPositions(state, width, height);
    const firstDistance = distance(point, { x: coupled.x1, y: coupled.y });
    const secondDistance = distance(point, { x: coupled.x2, y: coupled.y });
    const nearest = Math.min(firstDistance, secondDistance);
    if (nearest > 48) {
      return null;
    }
    return { mechanism, part: firstDistance <= secondDistance ? 'first' : 'second' };
  }
  if (mechanism === 'suspension') {
    const suspension = suspensionPosition(state, width, height, params.driveAmplitude, params.driveFrequency);
    return Math.abs(point.x - suspension.massX) < 84 && Math.abs(point.y - suspension.massY) < 60 ? { mechanism } : null;
  }

  const positions = doublePendulumPositions(state, width, height);
  const first = { x: positions.x1, y: positions.y1 };
  const second = { x: positions.x2, y: positions.y2 };
  const firstDistance = distance(point, first);
  const secondDistance = distance(point, second);
  if (secondDistance < Math.max(36, height * 0.065)) {
    return { mechanism, part: 'second' };
  }
  if (firstDistance < Math.max(32, height * 0.06)) {
    return { mechanism, part: 'first' };
  }
  return null;
}

function inverseDoublePendulum(
  point: CanvasPoint,
  pivot: CanvasPoint,
  currentJoint: CanvasPoint,
  width: number,
  height: number,
): { theta1: number; theta2: number } | null {
  const scale = Math.max(155, Math.min(width / 1.82, height / 1.92, 420));
  const l1 = DOUBLE_PENDULUM_LENGTHS_M[0] * scale;
  const l2 = DOUBLE_PENDULUM_LENGTHS_M[1] * scale;
  let dx = point.x - pivot.x;
  let dy = point.y - pivot.y;
  let reach = Math.hypot(dx, dy);
  const minReach = Math.abs(l1 - l2) + 2;
  const maxReach = l1 + l2 - 2;
  if (reach < 1e-6) {
    return null;
  }
  if (reach < minReach || reach > maxReach) {
    const clampedReach = clamp(reach, minReach, maxReach);
    dx *= clampedReach / reach;
    dy *= clampedReach / reach;
    reach = clampedReach;
  }

  const ux = dx / reach;
  const uy = dy / reach;
  const along = (l1 * l1 - l2 * l2 + reach * reach) / (2 * reach);
  const sideways = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const baseX = along * ux;
  const baseY = along * uy;
  const candidates = [
    { x: baseX - sideways * uy, y: baseY + sideways * ux },
    { x: baseX + sideways * uy, y: baseY - sideways * ux },
  ];
  const currentX = currentJoint.x - pivot.x;
  const currentY = currentJoint.y - pivot.y;
  const joint = distance(candidates[0], { x: currentX, y: currentY }) <= distance(candidates[1], { x: currentX, y: currentY })
    ? candidates[0]
    : candidates[1];
  return {
    theta1: Math.atan2(joint.x, joint.y),
    theta2: Math.atan2(dx - joint.x, dy - joint.y),
  };
}

function dragValueFromPoint(
  target: DragTarget,
  state: readonly number[],
  width: number,
  height: number,
  params: PhysicsParams,
  point: CanvasPoint,
): DragValue | null {
  if (target.mechanism === 'spring-cart') {
    const geometry = cartPosition(0, width, height);
    return clamp((point.x - geometry.x) / geometry.scale, -0.48, 0.48);
  }
  if (target.mechanism === 'pendulum') {
    const pendulum = pendulumPosition(state[0], width, height, params.length);
    return Math.atan2(point.x - pendulum.pivotX, point.y - pendulum.pivotY);
  }
  if (target.mechanism === 'cart-pole') {
    const cartPole = cartPolePositions(state, width, height, params.length);
    return Math.atan2(point.x - cartPole.cartX, -(point.y - cartPole.cartY));
  }
  if (target.mechanism === 'coupled-oscillators') {
    const coupled = coupledPositions(state, width, height);
    const equilibrium = target.part === 'second' ? width * 0.65 : width * 0.35;
    return clamp((point.x - equilibrium) / coupled.scale, -0.46, 0.46);
  }
  if (target.mechanism === 'suspension') {
    const suspension = suspensionPosition(state, width, height, params.driveAmplitude, params.driveFrequency);
    return clamp((height * 0.38 - point.y) / suspension.scale, -0.28, 0.28);
  }

  const positions = doublePendulumPositions(state, width, height);
  if (target.part === 'first') {
    return Math.atan2(point.x - positions.pivotX, point.y - positions.pivotY);
  }
  return inverseDoublePendulum(
    point,
    { x: positions.pivotX, y: positions.pivotY },
    { x: positions.x1, y: positions.y1 },
    width,
    height,
  );
}

function currentDragValue(target: DragTarget, state: readonly number[]): DragValue | null {
  if (target.mechanism === 'spring-cart' || target.mechanism === 'pendulum' || target.mechanism === 'suspension') {
    return state[0];
  }
  if (target.mechanism === 'cart-pole') {
    return state[2];
  }
  if (target.mechanism === 'coupled-oscillators') {
    return state[target.part === 'second' ? 2 : 0];
  }
  if (target.mechanism === 'double-pendulum') {
    if (target.part === 'first') {
      return state[0];
    }
    return { theta1: state[0], theta2: state[2] };
  }
  return null;
}

function isAngularDrag(target: DragTarget): boolean {
  return target.mechanism === 'pendulum' || target.mechanism === 'cart-pole' || target.mechanism === 'double-pendulum';
}

function continuousAngle(value: number, reference: number): number {
  return reference + Math.atan2(Math.sin(value - reference), Math.cos(value - reference));
}

function velocityLimit(target: DragTarget): number {
  if (target.mechanism === 'pendulum' || target.mechanism === 'cart-pole' || target.mechanism === 'double-pendulum') {
    return 11;
  }
  return 4.5;
}

function keyboardImpulse(mechanism: MechanismId, state: number[], key: string): boolean {
  const horizontal = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  const vertical = key === 'ArrowDown' ? -1 : key === 'ArrowUp' ? 1 : 0;
  if (horizontal === 0 && vertical === 0) {
    return false;
  }
  const linear = 0.34;
  const angular = 0.52;
  if (mechanism === 'spring-cart') {
    state[1] += (horizontal !== 0 ? horizontal : vertical) * linear;
    return true;
  }
  if (mechanism === 'pendulum' || mechanism === 'cart-pole') {
    const index = mechanism === 'pendulum' ? 1 : 3;
    state[index] += (horizontal !== 0 ? horizontal : vertical) * angular;
    return true;
  }
  if (mechanism === 'double-pendulum') {
    if (horizontal !== 0) {
      state[1] += horizontal * angular;
    } else {
      state[3] += vertical * angular;
    }
    return true;
  }
  if (mechanism === 'coupled-oscillators') {
    if (horizontal !== 0) {
      state[1] += horizontal * linear;
    } else {
      state[3] += vertical * linear;
    }
    return true;
  }
  if (mechanism === 'suspension') {
    state[1] += (vertical !== 0 ? vertical : horizontal) * linear;
    return true;
  }
  return false;
}

function applyDragValue(state: number[], target: DragTarget, value: DragValue, velocity = 0): void {
  const limitedVelocity = clamp(velocity, -velocityLimit(target), velocityLimit(target));
  if (target.mechanism === 'spring-cart' && typeof value === 'number') {
    state[0] = value;
    state[1] = limitedVelocity;
    return;
  }
  if (target.mechanism === 'pendulum' && typeof value === 'number') {
    state[0] = value;
    state[1] = limitedVelocity;
    return;
  }
  if (target.mechanism === 'cart-pole' && typeof value === 'number') {
    state[2] = value;
    state[3] = limitedVelocity;
    return;
  }
  if (target.mechanism === 'coupled-oscillators' && typeof value === 'number') {
    const positionIndex = target.part === 'second' ? 2 : 0;
    state[positionIndex] = value;
    state[positionIndex + 1] = limitedVelocity;
    return;
  }
  if (target.mechanism === 'suspension' && typeof value === 'number') {
    state[0] = value;
    state[1] = limitedVelocity;
    return;
  }
  if (target.mechanism === 'double-pendulum') {
    if (typeof value === 'number') {
      state[0] = value;
      state[1] = limitedVelocity;
    } else {
      state[0] = value.theta1;
      state[1] = 0;
      state[2] = value.theta2;
      state[3] = 0;
    }
  }
}

function doublePendulumReleaseVelocity(
  state: readonly number[],
  width: number,
  height: number,
  pixelVelocity: CanvasPoint,
): { omega1: number; omega2: number } {
  const scale = Math.max(155, Math.min(width / 1.82, height / 1.92, 420));
  const vx = pixelVelocity.x / scale;
  const vy = pixelVelocity.y / scale;
  const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
  const j11 = l1 * Math.cos(state[0]);
  const j12 = l2 * Math.cos(state[2]);
  const j21 = -l1 * Math.sin(state[0]);
  const j22 = -l2 * Math.sin(state[2]);
  const a = j11 * j11 + j21 * j21;
  const b = j11 * j12 + j21 * j22;
  const c = j12 * j12 + j22 * j22;
  const regularization = Math.max(1e-8, (a + c) * 1e-5);
  const aDamped = a + regularization;
  const cDamped = c + regularization;
  const determinant = aDamped * cDamped - b * b;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) {
    return { omega1: 0, omega2: 0 };
  }
  const rhs1 = j11 * vx + j21 * vy;
  const rhs2 = j12 * vx + j22 * vy;
  return {
    omega1: clamp((cDamped * rhs1 - b * rhs2) / determinant, -11, 11),
    omega2: clamp((aDamped * rhs2 - b * rhs1) / determinant, -11, 11),
  };
}

function equilibriumSignal(mechanism: MechanismId, state: readonly number[]): PhaseSample | null {
  if (mechanism === 'projectile-drag') {
    return null;
  }
  const coordinate = phaseCoordinate(mechanism, state);
  return { position: coordinate.position, velocity: coordinate.velocity };
}

function recordEnergySample(simulation: SimulationMemory, params: PhysicsParams): void {
  const parts = mechanicalEnergyParts(simulation.mechanism, simulation.state, params);
  const last = simulation.energyTrail[simulation.energyTrail.length - 1];
  if (last && simulation.t === last.t) {
    last.value = parts.total;
    last.kinetic = parts.kinetic;
    last.potential = parts.potential;
    return;
  }
  if (!last || simulation.t - last.t >= 1 / 60) {
    simulation.energyTrail.push({ t: simulation.t, value: parts.total, kinetic: parts.kinetic, potential: parts.potential });
    if (simulation.energyTrail.length > 180) {
      simulation.energyTrail.shift();
    }
  }
}

function recordPhaseSample(simulation: SimulationMemory): void {
  const coordinate = phaseCoordinate(simulation.mechanism, simulation.state);
  const sample = { position: coordinate.position, velocity: coordinate.velocity };
  const last = simulation.phaseTrail[simulation.phaseTrail.length - 1];
  if (!last || Math.hypot(sample.position - last.position, sample.velocity - last.velocity) > 0.006) {
    simulation.phaseTrail.push(sample);
    if (simulation.phaseTrail.length > 190) {
      simulation.phaseTrail.shift();
    }
  }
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
  interactive = false,
  showPhase = false,
  soundEnabled = false,
}: LiveMechanismCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paramsRef = useRef(params);
  const simulationRef = useRef<SimulationMemory | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const tickCountRef = useRef(0);

  useEffect(() => {
    paramsRef.current = params;
  }, [params]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const createSimulation = useCallback((): SimulationMemory => {
    const definition = MECHANISMS[mechanism];
    const startingState = Array.from(initialState ?? definition.initialStateForParams?.(paramsRef.current) ?? definition.initialState);
    const startingPhase = phaseCoordinate(mechanism, startingState);
    const startingEnergy = mechanicalEnergyParts(mechanism, startingState, paramsRef.current);
    const simulation: SimulationMemory = {
      mechanism,
      state: startingState,
      t: 0,
      trail: [],
      phaseTrail: [{ position: startingPhase.position, velocity: startingPhase.velocity }],
      energyTrail: [{ t: 0, value: startingEnergy.total, kinetic: startingEnergy.kinetic, potential: startingEnergy.potential }],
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
        simulation.phaseTrail = [];
        simulation.energyTrail = [];
      }
      recordPhaseSample(simulation);
      recordEnergySample(simulation, paramsRef.current);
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
    if (showPhase) {
      const phase = phaseCoordinate(mechanism, simulation.state);
      drawPhasePortrait(ctx, simulation.phaseTrail, metrics.width, {
        positionLabel: phase.positionLabel,
        velocityLabel: phase.velocityLabel,
      }, simulation.t, simulation.energyTrail);
      canvas.dataset.phaseSamples = String(simulation.phaseTrail.length);
      canvas.dataset.energySamples = String(simulation.energyTrail.length);
    }
    canvas.dataset.state = simulation.state.map((value) => value.toFixed(6)).join(',');
    canvas.dataset.time = simulation.t.toFixed(4);
    const energyParts = mechanicalEnergyParts(mechanism, simulation.state, paramsRef.current);
    canvas.dataset.energy = energyParts.total.toFixed(6);
    canvas.dataset.energyKinetic = energyParts.kinetic.toFixed(6);
    canvas.dataset.energyPotential = energyParts.potential.toFixed(6);
  }, [mechanism, showPhase]);

  useEffect(() => {
    simulationRef.current = createSimulation();
    tickCountRef.current = 0;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.dataset.tickCount = '0';
    }
    draw();
  }, [createSimulation, draw]);

  useEffect(() => {
    if (!interactive) {
      return undefined;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }

    const pointFor = (event: PointerEvent): CanvasPoint => {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const hitAt = (point: CanvasPoint): DragTarget | null => {
      const simulation = simulationRef.current;
      if (!simulation) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      return interactionHitTest(mechanism, simulation.state, rect.width, rect.height, paramsRef.current, point);
    };

    const begin = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      const simulation = simulationRef.current;
      const point = pointFor(event);
      const target = hitAt(point);
      if (!simulation || !target) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const rawValue = dragValueFromPoint(target, simulation.state, rect.width, rect.height, paramsRef.current, point);
      if (rawValue === null) {
        return;
      }
      const currentValue = currentDragValue(target, simulation.state);
      const offset = typeof rawValue === 'number' && typeof currentValue === 'number' ? currentValue - rawValue : 0;
      const initialValue = typeof rawValue === 'number' ? rawValue + offset : rawValue;
      event.preventDefault();
      dragRef.current = {
        target,
        pointerId: event.pointerId,
        lastValue: initialValue,
        lastTime: performance.now(),
        velocity: 0,
        offset,
        lastPoint: point,
        pointVelocity: { x: 0, y: 0 },
      };
      applyDragValue(simulation.state, target, initialValue, 0);
      recordPhaseSample(simulation);
      recordEnergySample(simulation, paramsRef.current);
      simulation.trail = [];
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'grabbing';
      canvas.dataset.interaction = 'dragging';
      draw();
    };

    const move = (event: PointerEvent) => {
      const active = dragRef.current;
      const point = pointFor(event);
      if (!active || active.pointerId !== event.pointerId) {
        canvas.style.cursor = hitAt(point) ? 'grab' : '';
        return;
      }
      const simulation = simulationRef.current;
      if (!simulation) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const rawValue = dragValueFromPoint(active.target, simulation.state, rect.width, rect.height, paramsRef.current, point);
      if (rawValue === null) {
        return;
      }
      event.preventDefault();
      let value = typeof rawValue === 'number' ? rawValue + active.offset : rawValue;
      const now = performance.now();
      const dt = Math.max(0.001, (now - active.lastTime) / 1000);
      const rawPointVelocity = {
        x: (point.x - active.lastPoint.x) / dt,
        y: (point.y - active.lastPoint.y) / dt,
      };
      active.pointVelocity = {
        x: active.pointVelocity.x * 0.42 + rawPointVelocity.x * 0.58,
        y: active.pointVelocity.y * 0.42 + rawPointVelocity.y * 0.58,
      };
      active.lastPoint = point;
      if (typeof value === 'number' && typeof active.lastValue === 'number' && isAngularDrag(active.target)) {
        value = continuousAngle(value, active.lastValue);
      }
      if (typeof value === 'number' && typeof active.lastValue === 'number') {
        const estimate = (value - active.lastValue) / dt;
        active.velocity = active.velocity * 0.42 + estimate * 0.58;
      }
      active.lastValue = value;
      active.lastTime = now;
      applyDragValue(simulation.state, active.target, value, 0);
      recordPhaseSample(simulation);
      recordEnergySample(simulation, paramsRef.current);
      draw();
    };

    const end = (event: PointerEvent) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== event.pointerId) {
        return;
      }
      const simulation = simulationRef.current;
      if (simulation) {
        const currentValue = currentDragValue(active.target, simulation.state);
        if (currentValue !== null) {
          const velocityAgeSeconds = Math.max(0, (performance.now() - active.lastTime) / 1000);
          const velocityDecay = Math.exp(-velocityAgeSeconds * 14);
          applyDragValue(simulation.state, active.target, currentValue, active.velocity * velocityDecay);
          if (active.target.mechanism === 'double-pendulum' && active.target.part === 'second' && typeof currentValue !== 'number') {
            const rect = canvas.getBoundingClientRect();
            const release = doublePendulumReleaseVelocity(simulation.state, rect.width, rect.height, {
              x: active.pointVelocity.x * velocityDecay,
              y: active.pointVelocity.y * velocityDecay,
            });
            simulation.state[1] = release.omega1;
            simulation.state[3] = release.omega2;
          }
          recordPhaseSample(simulation);
          recordEnergySample(simulation, paramsRef.current);
        }
      }
      dragRef.current = null;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      canvas.style.cursor = 'grab';
      canvas.dataset.interaction = 'released';
      draw();
    };

    const keydown = (event: KeyboardEvent) => {
      const simulation = simulationRef.current;
      if (!simulation || !keyboardImpulse(mechanism, simulation.state, event.key)) {
        return;
      }
      event.preventDefault();
      recordPhaseSample(simulation);
      recordEnergySample(simulation, paramsRef.current);
      canvas.dataset.interaction = 'keyboard-impulse';
      draw();
    };

    const touchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const point = { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
      if (hitAt(point)) {
        event.preventDefault();
      }
    };
    const touchMove = (event: TouchEvent) => {
      if (dragRef.current) {
        event.preventDefault();
      }
    };

    canvas.addEventListener('keydown', keydown);
    canvas.addEventListener('touchstart', touchStart, { passive: false });
    canvas.addEventListener('touchmove', touchMove, { passive: false });
    canvas.addEventListener('pointerdown', begin);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    return () => {
      canvas.removeEventListener('keydown', keydown);
      canvas.removeEventListener('touchstart', touchStart);
      canvas.removeEventListener('touchmove', touchMove);
      canvas.removeEventListener('pointerdown', begin);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', end);
      canvas.removeEventListener('pointercancel', end);
      canvas.style.cursor = '';
    };
  }, [draw, interactive, mechanism]);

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
    const initialSignal = simulationRef.current ? equilibriumSignal(mechanism, simulationRef.current.state) : null;
    let previousEquilibriumSign = initialSignal && initialSignal.position !== 0 ? Math.sign(initialSignal.position) : 0;
    let lastTickSimulationTime = -Infinity;

    const frame = (now: number) => {
      const simulation = simulationRef.current;
      if (!simulation) {
        return;
      }
      const elapsed = Math.min(0.06, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      const { metrics } = prepareContext(canvas);
      if (!dragRef.current) {
        accumulator += elapsed * timeScale;
        let iterations = 0;
        while (accumulator >= fixedDt && iterations < 24) {
          simulation.state = rk4Step(simulation.state, simulation.t, fixedDt, (s, time) =>
            definition.derivatives(s, time, paramsRef.current),
          );
          simulation.t += fixedDt;
          const signal = equilibriumSignal(mechanism, simulation.state);
          if (signal) {
            const sign = signal.position === 0 ? 0 : Math.sign(signal.position);
            if (
              sign !== 0 &&
              previousEquilibriumSign !== 0 &&
              sign !== previousEquilibriumSign &&
              Math.abs(signal.velocity) > 0.12
            ) {
              if (soundEnabledRef.current && simulation.t - lastTickSimulationTime > 0.12) {
                const intensity = clamp(Math.abs(signal.velocity) / 2.8, 0.35, 1);
                if (playClayTick(intensity)) {
                  tickCountRef.current += 1;
                  canvas.dataset.tickCount = String(tickCountRef.current);
                }
                lastTickSimulationTime = simulation.t;
              }
            }
            if (sign !== 0) {
              previousEquilibriumSign = sign;
            }
          }
          if (definition.resetCondition?.(simulation.state)) {
            simulation.state = Array.from(definition.initialStateForParams?.(paramsRef.current) ?? initialState ?? definition.initialState);
            simulation.t = 0;
            simulation.trail = [];
            simulation.phaseTrail = [];
            simulation.energyTrail = [];
          } else {
            const endpoint = mechanismEndPoint(mechanism, simulation.state, metrics.width, metrics.height, paramsRef.current);
            const lastPoint = simulation.trail[simulation.trail.length - 1];
            if (!lastPoint || Math.hypot(endpoint.x - lastPoint.x, endpoint.y - lastPoint.y) > 2.2) {
              simulation.trail.push(endpoint);
              if (simulation.trail.length > trailLength) {
                simulation.trail.shift();
              }
            }
          }
          accumulator -= fixedDt;
          iterations += 1;
        }
        if (iterations === 24) {
          accumulator = 0;
        }
      } else {
        accumulator = 0;
      }
      recordPhaseSample(simulation);
      recordEnergySample(simulation, paramsRef.current);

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
      aria-label={interactive ? `${label}. Drag the moving body or use arrow keys to nudge its velocity.` : label}
      aria-keyshortcuts={interactive ? 'ArrowLeft ArrowRight ArrowUp ArrowDown' : undefined}
      tabIndex={interactive ? 0 : undefined}
      data-testid={testId}
    />
  );
}
