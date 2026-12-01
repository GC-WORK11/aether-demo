import { describe, expect, it } from 'vitest';
import {
  cartPoleDerivative,
  coupledOscillatorsDerivative,
  doublePendulumDerivative,
  DOUBLE_PENDULUM_LENGTHS_M,
  DOUBLE_PENDULUM_SECOND_MASS_RATIO,
  rk4Step,
  type PhysicsParams,
} from './mechanisms';
import {
  EXTRACTION_DURATION_S,
  EXTRACTION_FPS,
  EXTRACTION_PULSE,
  learnSpringDamper,
  measureRenderedPositions,
  percentError,
  simulateSpringCartTruth,
} from './inverse';

function standardDoublePendulumDerivative(state: readonly number[], params: PhysicsParams): number[] {
  const [theta1, omega1, theta2, omega2] = state;
  const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
  const m1 = params.mass;
  const m2 = params.mass * DOUBLE_PENDULUM_SECOND_MASS_RATIO;
  const gravity = params.gravity;
  const denominator = 2 * m1 + m2 - m2 * Math.cos(2 * theta1 - 2 * theta2);
  const alpha1 =
    (-gravity * (2 * m1 + m2) * Math.sin(theta1) -
      m2 * gravity * Math.sin(theta1 - 2 * theta2) -
      2 *
        Math.sin(theta1 - theta2) *
        m2 *
        (omega2 * omega2 * l2 + omega1 * omega1 * l1 * Math.cos(theta1 - theta2))) /
    (l1 * denominator);
  const alpha2 =
    (2 *
      Math.sin(theta1 - theta2) *
      (omega1 * omega1 * l1 * (m1 + m2) +
        gravity * (m1 + m2) * Math.cos(theta1) +
        omega2 * omega2 * l2 * m2 * Math.cos(theta1 - theta2))) /
    (l2 * denominator);
  return [omega1, alpha1, omega2, alpha2];
}

function doublePendulumEnergy(state: readonly number[], params: PhysicsParams): number {
  const [theta1, omega1, theta2, omega2] = state;
  const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
  const m1 = params.mass;
  const m2 = params.mass * DOUBLE_PENDULUM_SECOND_MASS_RATIO;
  const kinetic =
    0.5 * (m1 + m2) * l1 * l1 * omega1 * omega1 +
    0.5 * m2 * l2 * l2 * omega2 * omega2 +
    m2 * l1 * l2 * Math.cos(theta1 - theta2) * omega1 * omega2;
  const potential = -(m1 + m2) * params.gravity * l1 * Math.cos(theta1) - m2 * params.gravity * l2 * Math.cos(theta2);
  return kinetic + potential;
}

describe('double pendulum equations', () => {
  it('match the standard point-mass equations when spring and damping are zero', () => {
    const params: PhysicsParams = { mass: 1.4, stiffness: 0, damping: 0, gravity: 9.81 };
    const states = [
      [0.4, 0.1, -0.7, 0.3],
      [1.9, -0.4, -1.1, 0.8],
      [-0.8, 1.2, 0.6, -0.5],
    ];

    for (const state of states) {
      const ours = doublePendulumDerivative(state, 0, params);
      const reference = standardDoublePendulumDerivative(state, params);
      for (let index = 0; index < 4; index += 1) {
        expect(ours[index]).toBeCloseTo(reference[index], 10);
      }
    }
  });

  it('conserves energy tightly under undamped RK4 integration', () => {
    const params: PhysicsParams = { mass: 1.35, stiffness: 0, damping: 0, gravity: 9.81 };
    let state = [2.08, 0, -1.34, 0];
    const dt = 1 / 480;
    const initialEnergy = doublePendulumEnergy(state, params);

    for (let step = 0; step < 3 * 480; step += 1) {
      state = rk4Step(state, step * dt, dt, (s, time) => doublePendulumDerivative(s, time, params));
    }

    const finalEnergy = doublePendulumEnergy(state, params);
    expect(Math.abs((finalEnergy - initialEnergy) / initialEnergy)).toBeLessThan(2e-5);
  });
});

describe('added mechanism dynamics', () => {
  it('keeps a lightly displaced cart-pole oscillating near the stable vertical', () => {
    const params: PhysicsParams = {
      mass: 1.55,
      secondaryMass: 0.42,
      stiffness: 0,
      damping: 0,
      coupling: 0,
      gravity: 9.81,
      length: 0.72,
    };
    let state = [0, 0, 0.22, 0];
    let maxAbsTheta = 0;
    const dt = 1 / 480;
    for (let step = 0; step < 2 * 480; step += 1) {
      state = rk4Step(state, step * dt, dt, (s, time) => cartPoleDerivative(s, time, params));
      maxAbsTheta = Math.max(maxAbsTheta, Math.abs(state[2]));
    }
    expect(maxAbsTheta).toBeLessThan(0.45);
    expect(Math.abs(state[2])).toBeLessThan(0.32);
    expect(state.every(Number.isFinite)).toBe(true);
  });

  it('exchanges motion between coupled oscillators without numerical blow-up', () => {
    const params: PhysicsParams = {
      mass: 1.2,
      secondaryMass: 1.6,
      stiffness: 22,
      coupling: 8,
      damping: 0.08,
      gravity: 9.81,
    };
    let state = [0.32, 0, -0.18, 0];
    let maxPosition = 0;
    const dt = 1 / 480;
    for (let step = 0; step < 3 * 480; step += 1) {
      state = rk4Step(state, step * dt, dt, (s, time) => coupledOscillatorsDerivative(s, time, params));
      maxPosition = Math.max(maxPosition, Math.abs(state[0]), Math.abs(state[2]));
    }
    expect(maxPosition).toBeGreaterThan(0.25);
    expect(maxPosition).toBeLessThan(0.6);
    expect(state.every(Number.isFinite)).toBe(true);
  });
});

describe('inverse dynamics', () => {
  it('recovers spring-cart parameters from pixel-quantized rendered positions', () => {
    const scenarios = [
      { truth: { mass: 1.32, stiffness: 34, damping: 0.7 }, scale: 420, width: 720 },
      { truth: { mass: 1.86, stiffness: 48, damping: 1.25 }, scale: 300, width: 560 },
      { truth: { mass: 2.28, stiffness: 55, damping: 1.65 }, scale: 180, width: 360 },
    ];

    for (const scenario of scenarios) {
      const truth: PhysicsParams = { ...scenario.truth, gravity: 9.81 };
      const continuous = simulateSpringCartTruth(truth, EXTRACTION_DURATION_S, 1 / 480, EXTRACTION_PULSE);
      const measurement = measureRenderedPositions(
        continuous,
        EXTRACTION_FPS,
        EXTRACTION_DURATION_S,
        scenario.scale,
        scenario.width,
      );
      const result = learnSpringDamper(measurement.samples, measurement.fps, EXTRACTION_PULSE);

      expect(percentError(result.learned.mass, truth.mass)).toBeLessThan(1.5);
      expect(percentError(result.learned.stiffness, truth.stiffness)).toBeLessThan(1.5);
      expect(percentError(result.learned.damping, truth.damping)).toBeLessThan(2.5);
      expect(result.relativeRmse).toBeLessThan(0.02);
      expect(result.residualSamples).toHaveLength(Math.floor(EXTRACTION_DURATION_S * EXTRACTION_FPS) + 1);
    }
  });
});
