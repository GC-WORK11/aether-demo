# AETHER live physics demo

A fully client-side interactive demonstration of the physics heart of [AETHER](https://github.com/GC-WORK11/aether): numerical mechanics in the browser, then inverse dynamics from observed motion.

No server, video upload, backend model, or hidden oracle is involved. Every mechanism on the page is advanced with explicit RK4 integration in TypeScript.

## What is in the page

1. **The drop** — a small choir of mechanisms starts moving on page load: chaotic double pendulum, cart-pole, coupled oscillators, driven suspension, and a projectile flying through quadratic air resistance.
2. **The extraction** — a hidden spring-cart receives a calibrated impulse. Only pixel-quantized rendered positions are sampled for four seconds. The browser shows the dominant frequency emerging in a dedicated readout with the live spectrum, provisional parameter errors, and error convergence, then estimates stiffness, damping, and mass. The final view replays the actual accepted nonlinear least-squares iterates as the table settles into the final fit, overlays observed and reconstructed displacement, plots the observed-minus-reconstruction residual, reports derived natural frequency, damping ratio, fit confidence, optimizer cost, iteration count, and local log-parameter sensitivities from the final Jacobian, and replays both motions together.
3. **The playground** — seven mechanisms (spring-cart, pendulum, double pendulum, cart-pole, coupled oscillators, suspension, and projectile drag) expose their physical constants while integration continues. The six restrained mechanisms can also be grabbed and perturbed directly; the drag edits the live dynamical state rather than replaying an animation. Trails use the same integrated endpoint positions as the mechanism rather than decorative offsets. Keyboard users can focus the same instrument and use arrow keys to inject small velocity impulses. Double-pendulum end drags estimate pointer velocity and solve the two-link Jacobian for angular release velocities. A small phase portrait traces the actual integrated position/velocity state in real time and labels the fixed-step RK4 integration rate and live simulation time. Beneath it, an energy trace plots the modeled mechanical energy for the active mechanism: total energy in terracotta, kinetic energy `T` in leaf green, and potential energy `U` in gold, including spring, gravitational, and coupling terms. Dissipation, energy exchange, and external drive work are therefore visible rather than smoothed away. Preset scenarios include *the swing*, *the bridge*, *the clock*, *the paper plane*, and *the resonant road*. Optional equilibrium-crossing ticks are off by default and use a tiny WebAudio clay-like transient; projectile flight has no equilibrium crossing and therefore remains silent.

The projectile experiment uses the point-mass equations `m x¨ = -½ρC_dA|v|v_x` and `m y¨ = -mg - ½ρC_dA|v|v_y`. It is presented as a repeated throw so each flight remains a finite, honest initial-value problem; launch speed and angle apply to the next throw rather than retroactively editing the current one.

The impulse in the extraction experiment is not decorative. Passive unforced oscillation of a linear mass-spring-damper determines ratios such as `k/m` and `c/m`; absolute mass is not observable without a known force or an equivalent scale. The small calibrated force pulse makes the mass identification physically meaningful.

## Inverse-dynamics method

The browser implementation follows the spirit of AETHER's inverse-dynamics stage:

- sampled positions are quantized at rendered-pixel resolution;
- FFT and autocorrelation estimate the oscillation frequency;
- peak amplitudes estimate the decay rate and seed the damping ratio;
- a nonlinear least-squares trajectory fit refines `m`, `k`, and `c` in log-parameter space using the known force pulse and RK4 simulation;
- the displayed errors are computed against the randomly selected hidden parameters for that run;
- intermediate fits during the four-second observation are retained and drawn as a convergence plot;
- local one-sigma parameter sensitivities are estimated in log-parameter space from the final Jacobian and residual variance. They measure local identifiability of this clean browser experiment, not a guarantee about video noise.

This idealized browser experiment is much cleaner than camera video, so its errors are normally small. For the full video pipeline, the source repository currently reports honest errors of **1.4% to 11.1%** on four ground-truth motions.

## Development

```bash
npm ci
npm run dev
```

Useful checks:

```bash
npm run typecheck
npm test
npm run build
```

The production JavaScript bundle is intentionally small; the current build is about 200 kB before compression.

## Browser verification

With the dev server running at `http://127.0.0.1:4173`, run:

```bash
npm run verify:e2e
```

The script drives real Chrome or Chromium through Playwright, captures desktop and mobile screenshots, checks for console errors, verifies that slider changes measurably alter integrated motion, exercises mouse and touch manipulation of the moving bodies, confirms empty-canvas touch gestures still scroll the page, runs the extraction twice with different hidden parameters, and checks the production bundle size. Set `CHROME_PATH` if Chrome is not in a standard location.

## Deployment

This is a static Vite site. `vercel.json` already declares:

- build command: `npm run build`
- output directory: `dist`

Import the repository into Vercel or run `vercel deploy` with an authenticated account. No environment variables are required.
