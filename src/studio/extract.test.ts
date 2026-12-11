import { describe, expect, it } from 'vitest';
import { extractFromTrack } from './extract';
import type { TrackedSample } from './tracker';

function syntheticPendulumTrack({
  frequencyHz,
  decayPerSecond,
  phaseRad,
  amplitudePx = 90,
  fps = 15,
  durationSeconds = 6,
  vertical = false,
}: {
  frequencyHz: number;
  decayPerSecond: number;
  phaseRad: number;
  amplitudePx?: number;
  fps?: number;
  durationSeconds?: number;
  vertical?: boolean;
}): TrackedSample[] {
  const samples: TrackedSample[] = [];
  const omega = 2 * Math.PI * frequencyHz;
  const steps = Math.floor(durationSeconds * fps);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / fps;
    const displacement = amplitudePx * Math.exp(-decayPerSecond * t) * Math.cos(omega * t + phaseRad);
    samples.push({
      timeSeconds: t,
      x: vertical ? 240 : 240 + displacement,
      y: vertical ? 180 + displacement : 180,
      movedFraction: 0.02,
    });
  }
  return samples;
}

describe('studio track extraction', () => {
  it('recovers frequency, pendulum length, decay, and phase from a horizontal swing', () => {
    const trueLength = 0.55;
    const trueFreq = Math.sqrt(9.81 / trueLength) / (2 * Math.PI);
    const truePhase = 0.45;
    const samples = syntheticPendulumTrack({
      frequencyHz: trueFreq,
      decayPerSecond: 0.085,
      phaseRad: truePhase,
    });

    const result = extractFromTrack(samples);
    expect(result).not.toBeNull();
    expect(result!.vertical).toBe(false);
    expect(Math.abs(result!.frequencyHz - trueFreq)).toBeLessThan(0.03);
    expect(result!.pendulumLengthMeters).not.toBeNull();
    expect(Math.abs(result!.pendulumLengthMeters! - trueLength)).toBeLessThan(0.06);
    expect(Math.abs(result!.decayPerSecond - 0.085)).toBeLessThan(0.03);
    const phaseDiff = Math.atan2(
      Math.sin(result!.phaseRad - truePhase),
      Math.cos(result!.phaseRad - truePhase),
    );
    expect(Math.abs(phaseDiff)).toBeLessThan(0.25);
    expect(result!.spectralPurity).toBeGreaterThanOrEqual(0.7);
    expect(result!.honestNotes.some((n) => n.includes('unsteady'))).toBe(false);
  });

  it('refuses to claim pendulum length for a vertical bounce', () => {
    const samples = syntheticPendulumTrack({
      frequencyHz: 0.85,
      decayPerSecond: 0.06,
      phaseRad: -0.2,
      vertical: true,
    });

    const result = extractFromTrack(samples);
    expect(result).not.toBeNull();
    expect(result!.vertical).toBe(true);
    expect(result!.pendulumLengthMeters).toBeNull();
    expect(result!.honestNotes.some((n) => n.includes('vertical'))).toBe(true);
  });
});
