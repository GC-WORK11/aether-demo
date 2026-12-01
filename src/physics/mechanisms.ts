export type MechanismId =
  | 'spring-cart'
  | 'pendulum'
  | 'double-pendulum'
  | 'cart-pole'
  | 'coupled-oscillators'
  | 'suspension'
  | 'projectile-drag';

export interface PhysicsParams {
  stiffness: number;
  damping: number;
  mass: number;
  gravity: number;
  secondaryMass?: number;
  coupling?: number;
  length?: number;
  driveAmplitude?: number;
  driveFrequency?: number;
  dragCoefficient?: number;
  airDensity?: number;
  crossSection?: number;
  launchSpeed?: number;
  launchAngle?: number;
}

export interface MechanismDefinition {
  id: MechanismId;
  name: string;
  shortName: string;
  initialState: number[];
  description: string;
  derivatives: (state: readonly number[], t: number, params: PhysicsParams) => number[];
  initialStateForParams?: (params: PhysicsParams) => number[];
  resetCondition?: (state: readonly number[]) => boolean;
}

export const DEFAULT_PARAMS: Record<MechanismId, PhysicsParams> = {
  'spring-cart': {
    stiffness: 38,
    damping: 0.85,
    mass: 1.65,
    gravity: 9.81,
    driveAmplitude: 0,
    driveFrequency: 0.82,
  },
  pendulum: {
    stiffness: 0.12,
    damping: 0.035,
    mass: 1.2,
    gravity: 9.81,
    length: 0.86,
  },
  'double-pendulum': {
    stiffness: 0.04,
    damping: 0.008,
    mass: 1.25,
    gravity: 9.81,
    secondaryMass: 0.9,
  },
  'cart-pole': {
    stiffness: 5.5,
    damping: 0.34,
    mass: 1.45,
    gravity: 9.81,
    secondaryMass: 0.42,
    length: 0.72,
    coupling: 0.018,
    driveAmplitude: 0,
    driveFrequency: 0.52,
  },
  'coupled-oscillators': {
    stiffness: 24,
    damping: 0.32,
    mass: 1.18,
    gravity: 9.81,
    secondaryMass: 1.42,
    coupling: 13.5,
    driveAmplitude: 0,
    driveFrequency: 0.7,
  },
  suspension: {
    stiffness: 62,
    damping: 3.4,
    mass: 1.85,
    gravity: 9.81,
    driveAmplitude: 0.045,
    driveFrequency: 1.05,
  },
  'projectile-drag': {
    stiffness: 0,
    damping: 0,
    mass: 0.08,
    gravity: 9.81,
    dragCoefficient: 0.47,
    airDensity: 1.225,
    crossSection: 0.01,
    launchSpeed: 12,
    launchAngle: 40,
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

function sinusoidalDrive(t: number, params: PhysicsParams): number {
  const amplitude = params.driveAmplitude ?? 0;
  const frequency = params.driveFrequency ?? 0;
  if (amplitude === 0 || frequency === 0) {
    return 0;
  }
  return amplitude * Math.sin(2 * Math.PI * frequency * t);
}

export function springCartAcceleration(
  x: number,
  v: number,
  t: number,
  params: PhysicsParams,
  force: (t: number) => number = () => 0,
): number {
  return (-params.stiffness * x - params.damping * v + force(t) + sinusoidalDrive(t, params)) / params.mass;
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
  const length = params.length ?? PENDULUM_LENGTH_M;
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
  const m2 = params.secondaryMass ?? params.mass * DOUBLE_PENDULUM_SECOND_MASS_RATIO;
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

export function cartPoleDerivative(
  state: readonly number[],
  t: number,
  params: PhysicsParams,
): number[] {
  const [x, v, theta, omega] = state;
  const cartMass = params.mass;
  const poleMass = params.secondaryMass ?? 0.42;
  const length = params.length ?? 0.72;
  const inertia = (poleMass * length * length) / 3;
  const centerLength = length / 2;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const coupling = poleMass * centerLength * cos;
  const drive = sinusoidalDrive(t, params);

  const a11 = cartMass + poleMass;
  const a12 = coupling;
  const a21 = coupling;
  const a22 = inertia;
  const b1 = poleMass * centerLength * sin * omega * omega - params.stiffness * x - params.damping * v + drive;
  const rotationalDamping = (params.coupling ?? 0) * omega;
  const b2 = poleMass * params.gravity * centerLength * sin - rotationalDamping;
  const determinant = Math.max(1e-9, a11 * a22 - a12 * a21);
  const cartAcceleration = (b1 * a22 - b2 * a12) / determinant;
  const poleAcceleration = (a11 * b2 - a21 * b1) / determinant;

  return [v, cartAcceleration, omega, poleAcceleration];
}

export function coupledOscillatorsDerivative(
  state: readonly number[],
  t: number,
  params: PhysicsParams,
): number[] {
  const [x1, v1, x2, v2] = state;
  const mass2 = params.secondaryMass ?? params.mass;
  const coupling = params.coupling ?? 0;
  const drive = sinusoidalDrive(t, params);
  const a1 = (-params.stiffness * x1 - params.damping * v1 + coupling * (x2 - x1) + drive) / params.mass;
  const a2 = (-params.stiffness * x2 - params.damping * v2 + coupling * (x1 - x2)) / mass2;
  return [v1, a1, v2, a2];
}

export function suspensionDerivative(
  state: readonly number[],
  _t: number,
  params: PhysicsParams,
): number[] {
  const [x, v, phase] = state;
  const amplitude = params.driveAmplitude ?? 0;
  const frequency = params.driveFrequency ?? 0;
  const angle = 2 * Math.PI * frequency * phase;
  const base = amplitude * Math.sin(angle);
  const baseVelocity = amplitude * 2 * Math.PI * frequency * Math.cos(angle);
  const acceleration = (-params.stiffness * (x - base) - params.damping * (v - baseVelocity)) / params.mass;
  return [v, acceleration, 1];
}

export function projectileDragDerivative(
  state: readonly number[],
  _t: number,
  params: PhysicsParams,
): number[] {
  const [, , vx, vy] = state;
  const mass = Math.max(1e-6, params.mass);
  const dragCoefficient = Math.max(0, params.dragCoefficient ?? 0.47);
  const airDensity = Math.max(0, params.airDensity ?? 1.225);
  const crossSection = Math.max(0, params.crossSection ?? 0.0043);
  const speed = Math.hypot(vx, vy);
  const dragAcceleration = (0.5 * airDensity * dragCoefficient * crossSection * speed) / mass;
  return [vx, vy, -dragAcceleration * vx, -params.gravity - dragAcceleration * vy, 1, 0, 0];
}

export function projectileInitialState(params: PhysicsParams): number[] {
  const speed = Math.max(0.1, params.launchSpeed ?? 12);
  const angle = ((params.launchAngle ?? 40) * Math.PI) / 180;
  const vx = speed * Math.cos(angle);
  const vy = speed * Math.sin(angle);
  return [0, 0.18, vx, vy, 0, vx, vy];
}


export interface MechanicalEnergyParts {
  kinetic: number;
  potential: number;
  total: number;
}

function energyParts(kinetic: number, potential: number): MechanicalEnergyParts {
  return { kinetic, potential, total: kinetic + potential };
}

export function mechanicalEnergyParts(
  mechanism: MechanismId,
  state: readonly number[],
  params: PhysicsParams,
): MechanicalEnergyParts {
  if (mechanism === 'spring-cart') {
    const [x, v] = state;
    return energyParts(0.5 * params.mass * v * v, 0.5 * params.stiffness * x * x);
  }
  if (mechanism === 'pendulum') {
    const [theta, omega] = state;
    const length = params.length ?? PENDULUM_LENGTH_M;
    const kinetic = 0.5 * params.mass * length * length * omega * omega;
    const potential =
      params.mass * params.gravity * length * (1 - Math.cos(theta)) +
      0.5 * params.stiffness * theta * theta;
    return energyParts(kinetic, potential);
  }
  if (mechanism === 'double-pendulum') {
    const [theta1, omega1, theta2, omega2] = state;
    const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
    const m1 = params.mass;
    const m2 = params.secondaryMass ?? params.mass * DOUBLE_PENDULUM_SECOND_MASS_RATIO;
    const kinetic =
      0.5 * (m1 + m2) * l1 * l1 * omega1 * omega1 +
      0.5 * m2 * l2 * l2 * omega2 * omega2 +
      m2 * l1 * l2 * Math.cos(theta1 - theta2) * omega1 * omega2;
    const potential =
      (m1 + m2) * params.gravity * l1 * (1 - Math.cos(theta1)) +
      m2 * params.gravity * l2 * (1 - Math.cos(theta2)) +
      0.5 * params.stiffness * theta1 * theta1 +
      0.5 * params.stiffness * (theta1 - theta2) * (theta1 - theta2);
    return energyParts(kinetic, potential);
  }
  if (mechanism === 'cart-pole') {
    const [x, v, theta, omega] = state;
    const poleMass = params.secondaryMass ?? 0.42;
    const length = params.length ?? 0.72;
    const centerLength = length / 2;
    const inertia = (poleMass * length * length) / 3;
    const kinetic =
      0.5 * (params.mass + poleMass) * v * v +
      poleMass * centerLength * Math.cos(theta) * v * omega +
      0.5 * inertia * omega * omega;
    const potential =
      poleMass * params.gravity * centerLength * (1 + Math.cos(theta)) +
      0.5 * params.stiffness * x * x;
    return energyParts(kinetic, potential);
  }
  if (mechanism === 'coupled-oscillators') {
    const [x1, v1, x2, v2] = state;
    const mass2 = params.secondaryMass ?? params.mass;
    const coupling = params.coupling ?? 0;
    const kinetic = 0.5 * params.mass * v1 * v1 + 0.5 * mass2 * v2 * v2;
    const potential =
      0.5 * params.stiffness * x1 * x1 +
      0.5 * params.stiffness * x2 * x2 +
      0.5 * coupling * (x2 - x1) * (x2 - x1);
    return energyParts(kinetic, potential);
  }
  if (mechanism === 'suspension') {
    const [x, v, phase] = state;
    const amplitude = params.driveAmplitude ?? 0;
    const frequency = params.driveFrequency ?? 0;
    const base = amplitude * Math.sin(2 * Math.PI * frequency * phase);
    const extension = x - base;
    return energyParts(0.5 * params.mass * v * v, 0.5 * params.stiffness * extension * extension);
  }
  const [, y, vx, vy] = state;
  return energyParts(0.5 * params.mass * (vx * vx + vy * vy), params.mass * params.gravity * y);
}

export function mechanicalEnergy(
  mechanism: MechanismId,
  state: readonly number[],
  params: PhysicsParams,
): number {
  return mechanicalEnergyParts(mechanism, state, params).total;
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
  'cart-pole': {
    id: 'cart-pole',
    name: 'cart-pole',
    shortName: 'balance',
    initialState: [0, 0, 0.12, 0],
    description: 'An uncontrolled inverted pole on a moving cart; it falls, then swings about the lower equilibrium.',
    derivatives: cartPoleDerivative,
  },
  'coupled-oscillators': {
    id: 'coupled-oscillators',
    name: 'coupled oscillators',
    shortName: 'coupled',
    initialState: [0.32, 0, -0.18, 0],
    description: 'Two carts exchanging energy through a coupling spring.',
    derivatives: coupledOscillatorsDerivative,
  },
  suspension: {
    id: 'suspension',
    name: 'driven suspension',
    shortName: 'road',
    initialState: [0.08, 0, 0],
    description: 'A suspended mass driven by a moving road profile.',
    derivatives: suspensionDerivative,
  },
  'projectile-drag': {
    id: 'projectile-drag',
    name: 'projectile with quadratic drag',
    shortName: 'flight',
    initialState: projectileInitialState(DEFAULT_PARAMS['projectile-drag']),
    description: 'A repeated throw integrating gravity and quadratic air resistance; the faint reference is the same throw without drag.',
    derivatives: projectileDragDerivative,
    initialStateForParams: projectileInitialState,
    resetCondition: (state) => state[4] > 0.35 && state[1] < 0.015 && state[3] < 0,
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
