import { useMemo, useState } from 'react';
import {
  DEFAULT_PARAMS,
  MECHANISMS,
  type MechanismId,
  type PhysicsParams,
} from '../physics/mechanisms';
import { LiveMechanismCanvas, supportsDirectManipulation } from './LiveMechanismCanvas';
import { ensureClayAudioContext } from '../audio/clayTick';

type ParamKey = keyof PhysicsParams;

interface SliderSpec {
  key: ParamKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  digits: number;
  note?: string;
}

interface Scenario {
  id: string;
  label: string;
  mechanism: MechanismId;
  params: PhysicsParams;
  initialState: number[];
}

const MECHANISM_ORDER: MechanismId[] = [
  'spring-cart',
  'pendulum',
  'double-pendulum',
  'cart-pole',
  'coupled-oscillators',
  'suspension',
  'projectile-drag',
];

function spec(
  key: ParamKey,
  label: string,
  unit: string,
  min: number,
  max: number,
  step: number,
  digits: number,
  note?: string,
): SliderSpec {
  return { key, label, unit, min, max, step, digits, note };
}

function driveSpecs(forceUnits: boolean): SliderSpec[] {
  return [
    spec(
      'driveAmplitude',
      'drive amplitude',
      forceUnits ? 'N' : 'm',
      0,
      forceUnits ? 14 : 0.12,
      forceUnits ? 0.05 : 0.001,
      forceUnits ? 2 : 3,
    ),
    spec('driveFrequency', 'drive frequency', 'Hz', 0.15, 2.4, 0.01, 2),
  ];
}

function sliderSpecs(mechanism: MechanismId): SliderSpec[] {
  if (mechanism === 'spring-cart') {
    return [
      spec('stiffness', 'spring stiffness', 'N/m', 4, 82, 0.1, 1),
      spec('damping', 'damper', 'N·s/m', 0.02, 5, 0.01, 2),
      spec('mass', 'mass', 'kg', 0.45, 3.2, 0.01, 2),
      ...driveSpecs(true),
    ];
  }
  if (mechanism === 'pendulum') {
    return [
      spec('stiffness', 'hinge stiffness', 'N·m/rad', 0, 0.8, 0.005, 3),
      spec('damping', 'hinge damping', 'N·m·s/rad', 0, 0.24, 0.001, 3),
      spec('mass', 'mass', 'kg', 0.45, 3.2, 0.01, 2),
      spec('length', 'length', 'm', 0.45, 1.25, 0.005, 3),
      spec('gravity', 'gravity', 'm/s²', 1.62, 24.79, 0.01, 2),
    ];
  }
  if (mechanism === 'double-pendulum') {
    return [
      spec('stiffness', 'hinge stiffness', 'N·m/rad', 0, 0.45, 0.005, 3),
      spec('damping', 'joint damping', 'N·m·s/rad', 0, 0.09, 0.001, 3),
      spec('mass', 'first mass', 'kg', 0.45, 3.2, 0.01, 2),
      spec('secondaryMass', 'second mass', 'kg', 0.2, 2.4, 0.01, 2),
      spec('gravity', 'gravity', 'm/s²', 1.62, 24.79, 0.01, 2),
    ];
  }
  if (mechanism === 'cart-pole') {
    return [
      spec('mass', 'cart mass', 'kg', 0.55, 3.4, 0.01, 2),
      spec('secondaryMass', 'pole mass', 'kg', 0.1, 1.2, 0.01, 2),
      spec('length', 'pole length', 'm', 0.35, 1.1, 0.005, 3),
      spec('stiffness', 'cart spring', 'N/m', 0, 20, 0.05, 2),
      spec('damping', 'cart damping', 'N·s/m', 0.02, 2.4, 0.01, 2),
      spec('coupling', 'pivot friction', 'N·m·s/rad', 0, 0.12, 0.001, 3),
      spec('gravity', 'gravity', 'm/s²', 1.62, 24.79, 0.01, 2),
      ...driveSpecs(true),
    ];
  }
  if (mechanism === 'coupled-oscillators') {
    return [
      spec('stiffness', 'anchor springs', 'N/m', 4, 70, 0.1, 1),
      spec('coupling', 'coupling spring', 'N/m', 0, 46, 0.1, 1),
      spec('damping', 'dampers', 'N·s/m', 0.02, 4, 0.01, 2),
      spec('mass', 'first mass', 'kg', 0.45, 3.2, 0.01, 2),
      spec('secondaryMass', 'second mass', 'kg', 0.45, 3.2, 0.01, 2),
      ...driveSpecs(true),
    ];
  }
  if (mechanism === 'projectile-drag') {
    return [
      spec('mass', 'ball mass', 'kg', 0.03, 0.45, 0.001, 3),
      spec('dragCoefficient', 'drag coefficient', 'C_d', 0, 1.2, 0.005, 3),
      spec('airDensity', 'air density', 'kg/m³', 0.2, 1.8, 0.005, 3),
      spec('crossSection', 'cross-section', 'm²', 0.001, 0.025, 0.0001, 4),
      spec('gravity', 'gravity', 'm/s²', 1.62, 24.79, 0.01, 2),
      spec('launchSpeed', 'launch speed', 'm/s', 5, 18, 0.05, 2, 'applies to the next throw'),
      spec('launchAngle', 'launch angle', '°', 18, 68, 0.5, 1, 'applies to the next throw'),
    ];
  }
  return [
    spec('stiffness', 'suspension spring', 'N/m', 12, 150, 0.5, 1),
    spec('damping', 'shock absorber', 'N·s/m', 0.2, 12, 0.05, 2),
    spec('mass', 'suspended mass', 'kg', 0.6, 4.5, 0.01, 2),
    ...driveSpecs(false),
  ];
}

function initialStateMap(): Record<MechanismId, number[]> {
  return {
    'spring-cart': [...MECHANISMS['spring-cart'].initialState],
    pendulum: [...MECHANISMS.pendulum.initialState],
    'double-pendulum': [...MECHANISMS['double-pendulum'].initialState],
    'cart-pole': [...MECHANISMS['cart-pole'].initialState],
    'coupled-oscillators': [...MECHANISMS['coupled-oscillators'].initialState],
    suspension: [...MECHANISMS.suspension.initialState],
    'projectile-drag': [...MECHANISMS['projectile-drag'].initialState],
  };
}

const paperPlaneParams: PhysicsParams = {
  ...DEFAULT_PARAMS['projectile-drag'],
  mass: 0.04,
  dragCoefficient: 0.18,
  airDensity: 1.1,
  crossSection: 0.018,
  launchSpeed: 10,
  launchAngle: 32,
};

const resonantRoadParams: PhysicsParams = {
  ...DEFAULT_PARAMS.suspension,
  stiffness: 62,
  damping: 0.9,
  mass: 1.85,
  driveAmplitude: 0.055,
  driveFrequency: Math.sqrt(62 / 1.85) / (2 * Math.PI),
};

const SCENARIOS: Scenario[] = [
  {
    id: 'swing',
    label: 'the swing',
    mechanism: 'pendulum',
    params: {
      ...DEFAULT_PARAMS.pendulum,
      stiffness: 0.018,
      damping: 0.006,
      mass: 1.05,
      length: 1.05,
      gravity: 9.81,
    },
    initialState: [1.18, 0],
  },
  {
    id: 'bridge',
    label: 'the bridge',
    mechanism: 'coupled-oscillators',
    params: {
      ...DEFAULT_PARAMS['coupled-oscillators'],
      stiffness: 18,
      coupling: 7.5,
      damping: 0.14,
      mass: 1.35,
      secondaryMass: 1.75,
      driveAmplitude: 2.4,
      driveFrequency: 0.72,
    },
    initialState: [0, 0, 0, 0],
  },
  {
    id: 'clock',
    label: 'the clock',
    mechanism: 'pendulum',
    params: {
      ...DEFAULT_PARAMS.pendulum,
      stiffness: 0.026,
      damping: 0.003,
      mass: 1.4,
      length: 0.86,
      gravity: 9.81,
    },
    initialState: [0.22, 0],
  },
  {
    id: 'paper-plane',
    label: 'the paper plane',
    mechanism: 'projectile-drag',
    params: paperPlaneParams,
    initialState: MECHANISMS['projectile-drag'].initialStateForParams?.(paperPlaneParams) ?? [...MECHANISMS['projectile-drag'].initialState],
  },
  {
    id: 'resonant-road',
    label: 'the resonant road',
    mechanism: 'suspension',
    params: resonantRoadParams,
    initialState: [0, 0, 0],
  },
];

export function PlaygroundAct() {
  const [mechanism, setMechanism] = useState<MechanismId>('pendulum');
  const [paramsByMechanism, setParamsByMechanism] = useState<Record<MechanismId, PhysicsParams>>(DEFAULT_PARAMS);
  const [initialStates, setInitialStates] = useState<Record<MechanismId, number[]>>(initialStateMap);
  const [resetIndex, setResetIndex] = useState(0);
  const [activeScenario, setActiveScenario] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [motionRunning, setMotionRunning] = useState(
    () => typeof window === 'undefined' || !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const params = paramsByMechanism[mechanism];
  const soundSupported = mechanism !== 'projectile-drag';
  const specs = sliderSpecs(mechanism);
  const initialState = useMemo(
    () => [...initialStates[mechanism]],
    [initialStates, mechanism, resetIndex],
  );

  const updateParam = (key: ParamKey, value: number) => {
    setActiveScenario(null);
    setParamsByMechanism((current) => ({
      ...current,
      [mechanism]: {
        ...current[mechanism],
        [key]: value,
      },
    }));
  };

  const applyScenario = (scenario: Scenario) => {
    setMechanism(scenario.mechanism);
    setParamsByMechanism((current) => ({
      ...current,
      [scenario.mechanism]: { ...scenario.params },
    }));
    setInitialStates((current) => ({
      ...current,
      [scenario.mechanism]: [...scenario.initialState],
    }));
    setResetIndex((value) => value + 1);
    setActiveScenario(scenario.id);
    setMotionRunning(true);
  };

  const resetMechanism = () => {
    const definition = MECHANISMS[mechanism];
    const resetState = definition.initialStateForParams?.(paramsByMechanism[mechanism]) ?? definition.initialState;
    setInitialStates((current) => ({
      ...current,
      [mechanism]: [...resetState],
    }));
    setResetIndex((value) => value + 1);
    setActiveScenario(null);
  };

  const toggleSound = async () => {
    if (soundEnabled) {
      setSoundEnabled(false);
      return;
    }
    const context = await ensureClayAudioContext();
    setSoundEnabled(Boolean(context));
  };

  return (
    <section className="act playground-act" aria-labelledby="playground-title">
      <div className="act-heading">
        <span className="act-number">iii</span>
        <div>
          <p className="eyebrow">playground</p>
          <h2 id="playground-title">Change the constants while it moves.</h2>
        </div>
      </div>

      <div className="playground-grid">
        <div className="instrument playground-instrument">
          <LiveMechanismCanvas
            mechanism={mechanism}
            params={params}
            label={`Live ${MECHANISMS[mechanism].name} simulation`}
            initialState={initialState}
            paused={!motionRunning}
            trailLength={mechanism === 'double-pendulum' ? 170 : 120}
            testId="playground-canvas"
            interactive={supportsDirectManipulation(mechanism)}
            showPhase
            soundEnabled={soundEnabled}
          />
          <div className="canvas-caption">
            <span>{MECHANISMS[mechanism].description}</span>
            {supportsDirectManipulation(mechanism) && <span>drag · arrow keys nudge</span>}
          </div>
        </div>

        <div className="control-panel" data-testid="control-panel">
          <div className="mechanism-picker" role="group" aria-label="Mechanism">
            {MECHANISM_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                className={id === mechanism ? 'selected' : ''}
                aria-pressed={id === mechanism}
                onClick={() => setMechanism(id)}
                data-mechanism={id}
              >
                {MECHANISMS[id].shortName}
              </button>
            ))}
          </div>

          <div className="scenario-block">
            <p className="slider-label">scenarios</p>
            <div className="mechanism-picker scenario-picker" role="group" aria-label="Preset scenarios">
              {SCENARIOS.map((scenario) => (
                <button
                  key={scenario.id}
                  type="button"
                  className={activeScenario === scenario.id && scenario.mechanism === mechanism ? 'selected' : ''}
                  aria-pressed={activeScenario === scenario.id && scenario.mechanism === mechanism}
                  onClick={() => applyScenario(scenario)}
                  data-scenario={scenario.id}
                >
                  {scenario.label}
                </button>
              ))}
            </div>
          </div>

          <div className="sliders">
            {specs.map((specification) => {
              const value = params[specification.key] ?? specification.min;
              return (
                <label className="slider-row" key={specification.key} data-param={specification.key}>
                  <span className="slider-meta">
                    <span>{specification.label}</span>
                    <output data-testid={`${specification.key}-value`}>
                      {value.toFixed(specification.digits)} <small>{specification.unit}</small>
                    </output>
                  </span>
                  <input
                    type="range"
                    min={specification.min}
                    max={specification.max}
                    step={specification.step}
                    value={value}
                    onChange={(event) => updateParam(specification.key, Number(event.target.value))}
                    aria-label={`${specification.label} in ${specification.unit}`}
                  />
                  {specification.note && <span className="slider-note">{specification.note}</span>}
                </label>
              );
            })}
          </div>

          <div className="playground-actions">
            <button type="button" className="text-action" onClick={() => setMotionRunning((running) => !running)}>
              {motionRunning ? 'pause motion' : 'run motion'}
            </button>
            <button
              type="button"
              className="text-action"
              aria-pressed={soundEnabled}
              data-testid="sound-toggle"
              disabled={!soundSupported}
              onClick={toggleSound}
            >
              {!soundSupported ? 'no equilibrium in flight' : soundEnabled ? 'equilibrium ticks on' : 'equilibrium ticks off'}
            </button>
            <button type="button" className="text-action reset-action" onClick={resetMechanism}>
              return to initial conditions
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
