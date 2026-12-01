# AETHER live physics demo

A fully client-side interactive demonstration of the physics heart of [AETHER](https://github.com/GC-WORK11/aether): numerical mechanics in the browser, then inverse dynamics from observed motion.

No server, video upload, backend model, or hidden oracle is involved. Every mechanism on the page is advanced with explicit RK4 integration in TypeScript.

## What is in the page

1. **The drop** — a chaotic double pendulum starts moving on page load.
2. **The extraction** — a hidden spring-cart receives a calibrated impulse. Only pixel-quantized rendered positions are sampled for four seconds. The browser then estimates stiffness, damping, and mass, compares them with the hidden truth, and replays observed and reconstructed motion together.
3. **The playground** — stiffness, damping, mass, and gravity controls act on a spring-cart, pendulum, and double pendulum while integration continues.

The impulse in the extraction experiment is not decorative. Passive unforced oscillation of a linear mass-spring-damper determines ratios such as `k/m` and `c/m`; absolute mass is not observable without a known force or an equivalent scale. The small calibrated force pulse makes the mass identification physically meaningful.

## Inverse-dynamics method

The browser implementation follows the spirit of AETHER's inverse-dynamics stage:

- sampled positions are quantized at rendered-pixel resolution;
- FFT and autocorrelation estimate the oscillation frequency;
- peak amplitudes estimate the decay rate and seed the damping ratio;
- a nonlinear least-squares trajectory fit refines `m`, `k`, and `c` in log-parameter space using the known force pulse and RK4 simulation;
- the displayed errors are computed against the randomly selected hidden parameters for that run.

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

The production JavaScript bundle is intentionally small; the current build is about 171 kB before compression.

## Browser verification

With the dev server running at `http://127.0.0.1:4173`, run:

```bash
npm run verify:e2e
```

The script drives real Chrome or Chromium through Playwright, captures desktop and mobile screenshots, checks for console errors, verifies that slider changes measurably alter integrated motion, runs the extraction twice with different hidden parameters, and checks the production bundle size. Set `CHROME_PATH` if Chrome is not in a standard location.

## Deployment

This is a static Vite site. `vercel.json` already declares:

- build command: `npm run build`
- output directory: `dist`

Import the repository into Vercel or run `vercel deploy` with an authenticated account. No environment variables are required.
