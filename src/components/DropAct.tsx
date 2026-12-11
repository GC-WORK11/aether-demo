import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_PARAMS, MECHANISMS, type MechanismId, type PhysicsParams } from '../physics/mechanisms';
import { LiveMechanismCanvas, supportsDirectManipulation, usePrefersReducedMotion } from './LiveMechanismCanvas';

interface HeroVoice {
  id: MechanismId;
  label: string;
  params: PhysicsParams;
  prewarmSeconds: number;
}

const HERO_VOICES: HeroVoice[] = [
  {
    id: 'double-pendulum',
    label: 'chaos',
    params: {
      ...DEFAULT_PARAMS['double-pendulum'],
      mass: 1.35,
      stiffness: 0,
      damping: 0,
      gravity: 9.81,
    },
    prewarmSeconds: 4.8,
  },
  {
    id: 'spring-cart',
    label: 'spring',
    params: {
      ...DEFAULT_PARAMS['spring-cart'],
      mass: 1.25,
      stiffness: 34,
      damping: 0.34,
    },
    prewarmSeconds: 1.7,
  },
  {
    id: 'cart-pole',
    label: 'balance',
    params: {
      ...DEFAULT_PARAMS['cart-pole'],
      stiffness: 4.2,
      damping: 0.24,
      coupling: 0.006,
    },
    prewarmSeconds: 0.3,
  },
  {
    id: 'coupled-oscillators',
    label: 'exchange',
    params: {
      ...DEFAULT_PARAMS['coupled-oscillators'],
      damping: 0.12,
      coupling: 10.5,
    },
    prewarmSeconds: 3.8,
  },
  {
    id: 'suspension',
    label: 'road',
    params: {
      ...DEFAULT_PARAMS.suspension,
      driveAmplitude: 0.055,
      driveFrequency: 0.92,
    },
    prewarmSeconds: 3.4,
  },
  {
    id: 'projectile-drag',
    label: 'flight',
    params: {
      ...DEFAULT_PARAMS['projectile-drag'],
      mass: 0.075,
      dragCoefficient: 0.52,
      crossSection: 0.012,
    },
    prewarmSeconds: 0.55,
  },
];

export function DropAct() {
  const reducedMotion = usePrefersReducedMotion();
  const [motionRequested, setMotionRequested] = useState(false);
  const [voiceId, setVoiceId] = useState<MechanismId>('double-pendulum');
  const [previewId, setPreviewId] = useState<MechanismId | null>(null);
  const activeId = previewId ?? voiceId;
  const voice = useMemo(
    () => HERO_VOICES.find((candidate) => candidate.id === activeId) ?? HERO_VOICES[0],
    [activeId],
  );
  const interactive = supportsDirectManipulation(voice.id);
  const [affordanceVisible, setAffordanceVisible] = useState(false);
  useEffect(() => {
    if (!interactive || reducedMotion) {
      return undefined;
    }
    let seen = false;
    try {
      seen = window.localStorage.getItem('aether-affordance-seen') === '1';
    } catch {
      seen = true;
    }
    if (seen) {
      return undefined;
    }
    const timer = window.setTimeout(() => setAffordanceVisible(true), 1500);
    return () => window.clearTimeout(timer);
  }, [interactive, reducedMotion]);
  const dismissAffordance = () => {
    if (!affordanceVisible) {
      return;
    }
    setAffordanceVisible(false);
    try {
      window.localStorage.setItem('aether-affordance-seen', '1');
    } catch {
      /* private mode */
    }
  };

  return (
    <section className="act drop-act" aria-labelledby="drop-title">
      <div className="drop-copy">
        <p className="eyebrow">aether</p>
        <h1 id="drop-title">Physics intelligence from motion.</h1>
        <p className="quiet-line">Live physics computed in your browser.</p>
        <p className="quiet-line studio-invite"><a href="#studio">try tracking a swing video in the studio</a></p>
        <div className="hero-voices" role="group" aria-label="Opening mechanism">
          {HERO_VOICES.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className={candidate.id === voice.id ? 'selected' : ''}
              aria-pressed={candidate.id === voice.id}
              onClick={() => setVoiceId(candidate.id)}
              onMouseEnter={() => setPreviewId(candidate.id)}
              onMouseLeave={() => setPreviewId(null)}
              onFocus={() => setPreviewId(candidate.id)}
              onBlur={() => setPreviewId(null)}
              data-hero-voice={candidate.id}
            >
              {candidate.label}
            </button>
          ))}
        </div>
        {interactive && <p className="hero-interaction-hint">drag · arrow keys nudge</p>}
        {reducedMotion && !motionRequested && (
          <p className="reduced-motion-note">
            motion is paused because reduced motion is preferred ·{' '}
            <button type="button" className="inline-text-action" onClick={() => setMotionRequested(true)}>
              set in motion
            </button>
          </p>
        )}
      </div>
      <div
        className="drop-instrument"
        onPointerDownCapture={dismissAffordance}
        onKeyDownCapture={dismissAffordance}
      >
        {affordanceVisible && interactive && (
          <div className="drag-affordance" aria-hidden="true">
            <span className="drag-affordance-ring" />
            drag the bob
          </div>
        )}
        <LiveMechanismCanvas
          mechanism={voice.id}
          params={voice.params}
          paused={reducedMotion && !motionRequested}
          label={`A live ${MECHANISMS[voice.id].name} integrated in the browser`}
          trailLength={voice.id === 'double-pendulum' ? 280 : 200}
          prewarmSeconds={voice.prewarmSeconds}
          testId="drop-canvas"
          interactive={interactive}
        />
      </div>
      <div className="scroll-hint" aria-hidden="true">
        <span />
      </div>
    </section>
  );
}
