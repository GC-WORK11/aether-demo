import { useMemo, useState } from 'react';
import {
  DEFAULT_PARAMS,
  MECHANISMS,
  type MechanismId,
  type PhysicsParams,
} from '../physics/mechanisms';
import { LiveMechanismCanvas } from './LiveMechanismCanvas';

type ParamKey = keyof PhysicsParams;

interface SliderSpec {
  key: ParamKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  digits: number;
  disabled?: boolean;
  note?: string;
}

const MECHANISM_ORDER: MechanismId[] = ['spring-cart', 'pendulum', 'double-pendulum'];

function sliderSpecs(mechanism: MechanismId): SliderSpec[] {
  const rotational = mechanism !== 'spring-cart';
  return [
    {
      key: 'stiffness',
      label: rotational ? 'hinge stiffness' : 'spring stiffness',
      unit: rotational ? 'N·m/rad' : 'N/m',
      min: mechanism === 'spring-cart' ? 4 : 0,
      max: mechanism === 'spring-cart' ? 82 : mechanism === 'pendulum' ? 0.8 : 0.45,
      step: mechanism === 'spring-cart' ? 0.1 : 0.005,
      digits: mechanism === 'spring-cart' ? 1 : 3,
    },
    {
      key: 'damping',
      label: rotational ? 'joint damping' : 'damper',
      unit: rotational ? 'N·m·s/rad' : 'N·s/m',
      min: mechanism === 'spring-cart' ? 0.02 : 0,
      max: mechanism === 'spring-cart' ? 5 : mechanism === 'pendulum' ? 0.24 : 0.09,
      step: mechanism === 'spring-cart' ? 0.01 : 0.001,
      digits: mechanism === 'spring-cart' ? 2 : 3,
    },
    {
      key: 'mass',
      label: mechanism === 'double-pendulum' ? 'first mass' : 'mass',
      unit: 'kg',
      min: 0.45,
      max: 3.2,
      step: 0.01,
      digits: 2,
    },
    {
      key: 'gravity',
      label: 'gravity',
      unit: 'm/s²',
      min: 1.62,
      max: 24.79,
      step: 0.01,
      digits: 2,
      disabled: mechanism === 'spring-cart',
      note:
        mechanism === 'spring-cart'
          ? 'perpendicular to this ideal horizontal rail, so absent from the equation'
          : undefined,
    },
  ];
}

export function PlaygroundAct() {
  const [mechanism, setMechanism] = useState<MechanismId>('pendulum');
  const [paramsByMechanism, setParamsByMechanism] = useState<Record<MechanismId, PhysicsParams>>(DEFAULT_PARAMS);
  const [resetIndex, setResetIndex] = useState(0);
  const [motionRunning, setMotionRunning] = useState(
    () => typeof window === 'undefined' || !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const params = paramsByMechanism[mechanism];
  const specs = sliderSpecs(mechanism);
  const initialState = useMemo(
    () => [...MECHANISMS[mechanism].initialState],
    [mechanism, resetIndex],
  );

  const updateParam = (key: ParamKey, value: number) => {
    setParamsByMechanism((current) => ({
      ...current,
      [mechanism]: {
        ...current[mechanism],
        [key]: value,
      },
    }));
  };

  const resetMechanism = () => {
    setResetIndex((value) => value + 1);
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
          />
          <div className="canvas-caption">
            <span>{MECHANISMS[mechanism].description}</span>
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

          <div className="sliders">
            {specs.map((spec) => (
              <label className={`slider-row ${spec.disabled ? 'disabled' : ''}`} key={spec.key} data-param={spec.key}>
                <span className="slider-meta">
                  <span>{spec.label}</span>
                  <output data-testid={`${spec.key}-value`}>
                    {params[spec.key].toFixed(spec.digits)} <small>{spec.unit}</small>
                  </output>
                </span>
                <input
                  type="range"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={params[spec.key]}
                  disabled={spec.disabled}
                  onChange={(event) => updateParam(spec.key, Number(event.target.value))}
                  aria-label={`${spec.label} in ${spec.unit}`}
                />
                {spec.note && <span className="slider-note">{spec.note}</span>}
              </label>
            ))}
          </div>

          <div className="playground-actions">
            <button type="button" className="text-action" onClick={() => setMotionRunning((running) => !running)}>
              {motionRunning ? 'pause motion' : 'run motion'}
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
