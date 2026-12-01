export type MechanismId = 'spring-cart' | 'pendulum' | 'double-pendulum';

export interface PhysicsParams {
  stiffness: number;
  damping: number;
  mass: number;
  gravity: number;
}

export interface MechanismDefinition {
  id: MechanismId;
  name: string;
  shortName: string;
  initialState: number[];
  description: string;
  derivatives: (state: readonly number[], t: number, params: PhysicsParams) => number[];
}

export const DEFAULT_PARAMS: Record<MechanismId, PhysicsParams> = {
  'spring-cart': {
    stiffness: 38,
    damping: 0.85,
    mass: 1.65,
    gravity: 9.81,
  },
  pendulum: {
    stiffness: 0.12,
    damping: 0.035,
    mass: 1.2,
    gravity: 9.81,
  },
  'double-pendulum': {
    stiffness: 0.04,
    damping: 0.008,
    mass: 1.25,
    gravity: 9.81,
  },
};

export const PENDULUM_LENGTH_M = 0.86;
export const DOUBLE_PENDULUM_LENGTHS_M = [0.58, 0.42] as const;
export const DOUBLE_PENDULUM_SECOND_MASS_RATIO = 0.72;

export function rk4Step(
  state: readonly number[],
  t: number,
  dt: number,
  derivatives: (state: readonly number[], t: number) => number[],
): number[] {
  const k1 = derivatives(state, t);
  const s2 = state.map((value, index) => value + (dt / 2) * k1[index]);
  const k2 = derivatives(s2, t + dt / 2);
  const s3 = state.map((value, index) => value + (dt / 2) * k2[index]);
  const k3 = derivatives(s3, t + dt / 2);
  const s4 = state.map((value, index) => value + dt * k3[index]);
  const k4 = derivatives(s4, t + dt);

  return state.map(
    (value, index) => value + (dt / 6) * (k1[index] + 2 * k2[index] + 2 * k3[index] + k4[index]),
  );
}

export function springCartAcceleration(
  x: number,
  v: number,
  t: number,
  params: PhysicsParams,
  force: (t: number) => number = () => 0,
): number {
  return (-params.stiffness * x - params.damping * v + force(t)) / params.mass;
}

export function springCartDerivative(
  state: readonly number[],
  t: number,
  params: PhysicsParams,
  force: (t: number) => number = () => 0,
): number[] {
  const [x, v] = state;
  return [v, springCartAcceleration(x, v, t, params, force)];
}

export function pendulumDerivative(
  state: readonly number[],
  _t: number,
  params: PhysicsParams,
): number[] {
  const [theta, omega] = state;
  const length = PENDULUM_LENGTH_M;
  const inertia = params.mass * length * length;
  const gravityTorque = -params.mass * params.gravity * length * Math.sin(theta);
  const springTorque = -params.stiffness * theta;
  const dampingTorque = -params.damping * omega;
  return [omega, (gravityTorque + springTorque + dampingTorque) / inertia];
}

export function doublePendulumDerivative(
  state: readonly number[],
  _t: number,
  params: PhysicsParams,
): number[] {
  const [theta1, omega1, theta2, omega2] = state;
  const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
  const m1 = params.mass;
  const m2 = params.mass * DOUBLE_PENDULUM_SECOND_MASS_RATIO;
  const delta = theta1 - theta2;
  const sinDelta = Math.sin(delta);
  const cosDelta = Math.cos(delta);

  const m11 = (m1 + m2) * l1 * l1;
  const m12 = m2 * l1 * l2 * cosDelta;
  const m22 = m2 * l2 * l2;

  const springQ1 = -2 * params.stiffness * theta1 + params.stiffness * theta2;
  const springQ2 = params.stiffness * theta1 - params.stiffness * theta2;
  const dampingQ1 = -2 * params.damping * omega1 + params.damping * omega2;
  const dampingQ2 = params.damping * omega1 - params.damping * omega2;

  const b1 =
    -m2 * l1 * l2 * sinDelta * omega2 * omega2 -
    (m1 + m2) * params.gravity * l1 * Math.sin(theta1) +
    springQ1 +
    dampingQ1;
  const b2 =
    m2 * l1 * l2 * sinDelta * omega1 * omega1 -
    m2 * params.gravity * l2 * Math.sin(theta2) +
    springQ2 +
    dampingQ2;

  const determinant = m11 * m22 - m12 * m12;
  const alpha1 = (b1 * m22 - b2 * m12) / determinant;
  const alpha2 = (m11 * b2 - m12 * b1) / determinant;

  return [omega1, alpha1, omega2, alpha2];
}

export const MECHANISMS: Record<MechanismId, MechanismDefinition> = {
  'spring-cart': {
    id: 'spring-cart',
    name: 'spring-cart',
    shortName: 'cart',
    initialState: [0.42, 0],
    description: 'A cart on a horizontal guide, held by a linear spring and damper.',
    derivatives: springCartDerivative,
  },
  pendulum: {
    id: 'pendulum',
    name: 'pendulum',
    shortName: 'pendulum',
    initialState: [0.82, 0],
    description: 'A rigid pendulum with gravity, a torsional hinge spring, and hinge damping.',
    derivatives: pendulumDerivative,
  },
  'double-pendulum': {
    id: 'double-pendulum',
    name: 'double pendulum',
    shortName: 'double',
    initialState: [2.08, 0, -1.34, 0],
    description: 'Two coupled pendulum links with hinge springs and viscous joint damping.',
    derivatives: doublePendulumDerivative,
  },
};

export function integrateMechanism(
  mechanism: MechanismId,
  initialState: readonly number[],
  params: PhysicsParams,
  duration: number,
  dt: number,
): number[][] {
  const definition = MECHANISMS[mechanism];
  const steps = Math.max(1, Math.ceil(duration / dt));
  const states: number[][] = [Array.from(initialState)];
  let state = Array.from(initialState);
  let t = 0;

  for (let index = 0; index < steps; index += 1) {
    state = rk4Step(state, t, dt, (s, time) => definition.derivatives(s, time, params));
    states.push(state);
    t += dt;
  }

  return states;
}
