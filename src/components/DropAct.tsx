import { useMemo, useState } from 'react';
import { DEFAULT_PARAMS } from '../physics/mechanisms';
import { LiveMechanismCanvas, usePrefersReducedMotion } from './LiveMechanismCanvas';

export function DropAct() {
  const reducedMotion = usePrefersReducedMotion();
  const [motionRequested, setMotionRequested] = useState(false);
  const heroParams = useMemo(
    () => ({
      ...DEFAULT_PARAMS['double-pendulum'],
      mass: 1.35,
      stiffness: 0,
      damping: 0,
      gravity: 9.81,
    }),
    [],
  );

  return (
    <section className="act drop-act" aria-labelledby="drop-title">
      <div className="drop-copy">
        <p className="eyebrow">aether</p>
        <h1 id="drop-title">Physics intelligence from motion.</h1>
        <p className="quiet-line">This is physics, computed live.</p>
        {reducedMotion && !motionRequested && (
          <p className="reduced-motion-note">
            motion is paused because reduced motion is preferred ·{' '}
            <button type="button" className="inline-text-action" onClick={() => setMotionRequested(true)}>
              set in motion
            </button>
          </p>
        )}
      </div>
      <div className="drop-instrument">
        <LiveMechanismCanvas
          mechanism="double-pendulum"
          params={heroParams}
          paused={reducedMotion && !motionRequested}
          label="A chaotic double pendulum integrated live in the browser"
          trailLength={190}
          prewarmSeconds={4.8}
          testId="drop-canvas"
        />
      </div>
      <div className="scroll-hint" aria-hidden="true">
        <span />
      </div>
    </section>
  );
}
