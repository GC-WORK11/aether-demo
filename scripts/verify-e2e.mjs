#!/usr/bin/env node
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const outputDir = path.join(rootDir, 'verification-output');
const baseUrl = process.env.VERIFY_URL ?? 'http://127.0.0.1:4173/';

fs.mkdirSync(outputDir, { recursive: true });

function assert(condition, message) {
  if (!condition) {
    throw new Error(`verification failed: ${message}`);
  }
}

function firstExisting(paths) {
  return paths.find((candidate) => candidate && fs.existsSync(candidate));
}

function numeric(text) {
  const match = String(text).replace('−', '-').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : Number.NaN;
}

function distance(a, b) {
  return Math.hypot(...a.map((value, index) => value - b[index]));
}

const chromePath = firstExisting([
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]);

if (!chromePath) {
  throw new Error('verification failed: no Chrome or Chromium executable found; set CHROME_PATH');
}

const consoleErrors = [];
const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath,
  args: ['--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});

function watchConsole(page, label) {
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ page: label, text: message.text() });
    }
  });
  page.on('pageerror', (error) => {
    consoleErrors.push({ page: label, text: error.message });
  });
}

async function screenshot(page, name) {
  const file = path.join(outputDir, name);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function readCanvasState(page, testId) {
  return page.locator(`[data-testid="${testId}"]`).evaluate((element) => ({
    time: Number(element.dataset.time ?? '0'),
    state: String(element.dataset.state ?? '')
      .split(',')
      .map(Number),
    sampleCount: Number(element.dataset.sampleCount ?? '0'),
    phaseSamples: Number(element.dataset.phaseSamples ?? '0'),
    energy: Number(element.dataset.energy ?? '0'),
    energyKinetic: Number(element.dataset.energyKinetic ?? '0'),
    energyPotential: Number(element.dataset.energyPotential ?? '0'),
    energySamples: Number(element.dataset.energySamples ?? '0'),
  }));
}

async function parseExtractionRows(page) {
  const rows = await page.locator('.result-row:not(.result-head)').evaluateAll((elements) =>
    elements.map((row) => Array.from(row.children).map((child) => child.textContent?.trim() ?? '')),
  );
  return rows.map((row) => ({
    parameter: row[0],
    learned: numeric(row[1]),
    truth: numeric(row[2]),
    errorPercent: numeric(row[3]),
    raw: row,
  }));
}

async function runExtraction(page, label, screenshots) {
  await page.locator('#extraction-title').scrollIntoViewIfNeeded();
  const button = page.locator('[data-testid="watch-learn-button"]');
  await button.click();
  await page.waitForTimeout(2100);
  const liveEstimates = await page.locator('[data-testid="live-estimates"]').innerText();
  assert(/Hz/.test(liveEstimates), `dominant frequency did not emerge during observation: ${liveEstimates}`);
  assert(/k error [\d.]+%/.test(liveEstimates) && /c error [\d.]+%/.test(liveEstimates) && /m error [\d.]+%/.test(liveEstimates), `live parameter errors missing: ${liveEstimates}`);
  assert((await page.locator('.instrument-live-spectrum .live-spectrum-plot').count()) === 1, 'live frequency spectrum is not visible during observation');
  assert((await page.locator('.instrument-live-convergence .live-convergence-plot').count()) === 1, 'live convergence plot is not visible during observation');
  assert((await page.locator('.live-convergence-plot circle').count()) >= 3, 'live convergence plot has no parameter estimates');
  const readoutVisible = await page.locator('[data-testid="observation-readout"]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  });
  assert(readoutVisible, 'observation readout is outside the viewport after auto-scroll');
  if (screenshots) {
    await page.locator('[data-testid="extraction-canvas"]').scrollIntoViewIfNeeded();
    summary.screenshots.push(await screenshot(page, `${label}-observing.png`));
  }
  await page.waitForSelector('[data-testid="extraction-results"]', { timeout: 9000 });
  assert((await page.locator('[data-testid="analysis-reveal"]').getAttribute('data-settled')) === 'false', 'analysis reveal did not begin in the settling state');
  const settlingStatus = await page.locator('[data-testid="extraction-status"]').innerText();
  assert(settlingStatus.includes('settling final fit'), `settling status missing: ${settlingStatus}`);
  const initialRows = await parseExtractionRows(page);
  await page.waitForSelector('[data-testid="analysis-reveal"][data-settled="true"]', { timeout: 3200 });
  await page.waitForTimeout(180);
  assert((await page.locator('.residual-plot').count()) === 1, 'final residual plot is missing');
  const rows = await parseExtractionRows(page);
  assert(JSON.stringify(initialRows) !== JSON.stringify(rows), 'result table did not replay convergence before settling');
  const status = await page.locator('[data-testid="extraction-status"]').innerText();
  const rmseMatch = status.match(/fit rmse ([\d.]+) mm/);
  const residualText = await page.locator('.residual-plot').textContent();
  assert(rmseMatch && residualText?.includes(`rmse ${rmseMatch[1]} mm`), `residual plot rmse does not match status: ${status} / ${residualText}`);
  const canvas = await readCanvasState(page, 'extraction-canvas');
  if (screenshots) {
    await page.locator('[data-testid="extraction-canvas"]').scrollIntoViewIfNeeded();
    summary.screenshots.push(await screenshot(page, `${label}-reconstruction.png`));
    await page.locator('[data-testid="analysis-reveal"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    summary.screenshots.push(await screenshot(page, `${label}-analysis.png`));
  }
  return { rows, status, canvas, liveEstimates };
}

function playgroundDragPoint(mechanism, state, width, height) {
  if (mechanism === 'spring-cart') {
    const scale = Math.max(145, Math.min(width * 0.43, height * 1.15, 430));
    return { x: width * 0.58 + state[0] * scale, y: height * 0.56 };
  }
  if (mechanism === 'pendulum') {
    const scale = Math.max(150, Math.min(width / 1.55, height / 1.38, 390));
    const length = 0.86 * scale;
    return { x: width * 0.5 + Math.sin(state[0]) * length, y: height * 0.18 + Math.cos(state[0]) * length };
  }
  if (mechanism === 'double-pendulum') {
    const scale = Math.max(155, Math.min(width / 1.82, height / 1.92, 420));
    const x1 = width * 0.5 + Math.sin(state[0]) * 0.58 * scale;
    const y1 = height * 0.24 + Math.cos(state[0]) * 0.58 * scale;
    return { x: x1 + Math.sin(state[2]) * 0.42 * scale, y: y1 + Math.cos(state[2]) * 0.42 * scale };
  }
  if (mechanism === 'cart-pole') {
    const scale = Math.max(135, Math.min(width * 0.32, height * 0.56, 310));
    const cartX = width * 0.5 + state[0] * scale;
    const cartY = height * 0.64;
    return { x: cartX + Math.sin(state[2]) * 0.72 * scale, y: cartY - Math.cos(state[2]) * 0.72 * scale };
  }
  if (mechanism === 'coupled-oscillators') {
    const scale = Math.max(105, Math.min(width * 0.28, 250));
    return { x: width * 0.35 + state[0] * scale, y: height * 0.56 };
  }
  const scale = Math.max(190, Math.min(height * 0.72, width * 0.72, 360));
  return { x: width * 0.5, y: height * 0.38 - state[0] * scale };
}

async function verifyDirectDrag(page, mechanism, dx, dy) {
  await page.locator(`[data-mechanism="${mechanism}"]`).click();
  await page.waitForTimeout(90);
  await page.locator('[data-testid="playground-canvas"]').evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.getByRole('button', { name: 'pause motion' }).click();
  await page.waitForTimeout(30);
  const canvas = page.locator('[data-testid="playground-canvas"]');
  const before = await canvas.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      state: String(element.dataset.state ?? '').split(',').map(Number),
    };
  });
  const point = playgroundDragPoint(mechanism, before.state, before.rect.width, before.rect.height);
  const startX = before.rect.x + point.x;
  const startY = before.rect.y + point.y;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 9 });
  await page.waitForTimeout(50);
  const during = await readCanvasState(page, 'playground-canvas');
  const duringInteraction = await canvas.evaluate((element) => element.dataset.interaction);
  await page.mouse.up();
  await page.waitForTimeout(30);
  const release = await readCanvasState(page, 'playground-canvas');
  if (mechanism === 'double-pendulum') {
    const angularReleaseSpeed = Math.hypot(release.state[1], release.state[3]);
    assert(angularReleaseSpeed > 0.05 && angularReleaseSpeed < 16, `double-pendulum release did not carry a finite kinematic angular velocity: ${angularReleaseSpeed}`);
  }
  await page.getByRole('button', { name: 'run motion' }).click();
  await page.waitForTimeout(220);
  const after = await readCanvasState(page, 'playground-canvas');
  const afterInteraction = await canvas.evaluate((element) => element.dataset.interaction);
  assert(duringInteraction === 'dragging' && afterInteraction === 'released', `${mechanism} drag interaction state incorrect: ${duringInteraction}/${afterInteraction}`);
  assert(distance(before.state, during.state) > 0.03, `${mechanism} drag did not measurably change state: ${before.state} -> ${during.state}`);
  assert(after.state.every(Number.isFinite), `${mechanism} state non-finite after direct manipulation`);
  return { before: before.state, during: during.state, release: release.state, after: after.state };
}

async function measureMotion(page, { mechanism, param, value, seconds = 1.2 }) {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.locator('#playground-title').scrollIntoViewIfNeeded();
  await page.locator(`[data-mechanism="${mechanism}"]`).click();
  if (param) {
    await page.locator(`[data-param="${param}"] input`).fill(String(value));
  }
  await page.locator('.reset-action').click();
  await page.waitForFunction(
    (target) => Number(document.querySelector('[data-testid="playground-canvas"]')?.dataset.time) >= target,
    seconds,
    { timeout: 6000 },
  );
  return readCanvasState(page, 'playground-canvas');
}

const summary = {
  url: baseUrl,
  browser: chromePath,
  screenshots: [],
  hero: {},
  extraction: {},
  playground: {},
  mobile: {},
  bundle: {},
  consoleErrors,
};

const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
watchConsole(desktop, 'desktop');
await desktop.goto(baseUrl, { waitUntil: 'networkidle' });
await desktop.waitForTimeout(2100);
summary.screenshots.push(await screenshot(desktop, 'desktop-hero.png'));
const heroBefore = await readCanvasState(desktop, 'drop-canvas');
await desktop.waitForTimeout(850);
const heroAfter = await readCanvasState(desktop, 'drop-canvas');
summary.hero = {
  before: heroBefore,
  after: heroAfter,
  stateDelta: distance(heroBefore.state, heroAfter.state),
};
assert(summary.hero.stateDelta > 0.01, `hero double pendulum did not integrate visibly (${summary.hero.stateDelta})`);

const heroVoiceStates = {};
for (const voice of ['double-pendulum', 'spring-cart', 'cart-pole', 'coupled-oscillators', 'suspension', 'projectile-drag']) {
  await desktop.locator(`[data-hero-voice="${voice}"]`).click();
  await desktop.waitForTimeout(700);
  const state = await readCanvasState(desktop, 'drop-canvas');
  assert(state.state.every(Number.isFinite), `${voice} hero state became non-finite`);
  assert(state.time > 0.15, `${voice} hero did not advance after selection`);
  heroVoiceStates[voice] = state;
  summary.screenshots.push(await screenshot(desktop, `hero-voice-${voice}.png`));
}
summary.hero.voices = heroVoiceStates;
assert(distance(heroVoiceStates['cart-pole'].state, heroVoiceStates['coupled-oscillators'].state) > 0.01, 'hero mechanism voices are not distinct');
await desktop.locator('[data-hero-voice="double-pendulum"]').click();

const reduced = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
});
watchConsole(reduced, 'reduced-motion');
await reduced.goto(baseUrl, { waitUntil: 'networkidle' });
await reduced.waitForTimeout(450);
const reducedBefore = await readCanvasState(reduced, 'drop-canvas');
await reduced.waitForTimeout(450);
const reducedStill = await readCanvasState(reduced, 'drop-canvas');
const reducedOptIn = reduced.getByRole('button', { name: 'set in motion' });
assert(await reducedOptIn.isVisible(), 'reduced-motion opt-in control is not visible');
assert(Math.abs(reducedStill.time - reducedBefore.time) < 0.001, `reduced-motion hero advanced before opt-in: ${reducedBefore.time} -> ${reducedStill.time}`);
const heroDragStart = await reduced.locator('[data-testid="drop-canvas"]').evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return {
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    state: String(element.dataset.state ?? '').split(',').map(Number),
  };
});
const heroPoint = playgroundDragPoint('double-pendulum', heroDragStart.state, heroDragStart.rect.width, heroDragStart.rect.height);
const heroX = heroDragStart.rect.x + heroPoint.x;
const heroY = heroDragStart.rect.y + heroPoint.y;
await reduced.mouse.move(heroX, heroY);
await reduced.mouse.down();
await reduced.mouse.move(heroX + 70, heroY - 70, { steps: 7 });
await reduced.waitForTimeout(50);
const heroDuring = await readCanvasState(reduced, 'drop-canvas');
const heroDuringInteraction = await reduced.locator('[data-testid="drop-canvas"]').evaluate((element) => element.dataset.interaction);
await reduced.mouse.up();
await reduced.waitForTimeout(80);
const heroAfterInteraction = await reduced.locator('[data-testid="drop-canvas"]').evaluate((element) => element.dataset.interaction);
assert(heroDuringInteraction === 'dragging' && heroAfterInteraction === 'released', `hero direct manipulation did not engage: ${heroDuringInteraction}/${heroAfterInteraction}`);
assert(distance(heroDragStart.state, heroDuring.state) > 0.03, `hero drag did not change double-pendulum state: ${heroDragStart.state} -> ${heroDuring.state}`);
summary.heroDrag = { before: heroDragStart.state, during: heroDuring.state };
summary.screenshots.push(await screenshot(reduced, 'reduced-motion-hero.png'));
await reducedOptIn.click();
await reduced.waitForTimeout(650);
const reducedAfterOptIn = await readCanvasState(reduced, 'drop-canvas');
assert(reducedAfterOptIn.time > reducedBefore.time + 0.15, `reduced-motion opt-in did not start integration: ${reducedBefore.time} -> ${reducedAfterOptIn.time}`);
summary.reducedMotion = {
  beforeTime: reducedBefore.time,
  stillTime: reducedStill.time,
  afterOptInTime: reducedAfterOptIn.time,
};
await reduced.close();

const firstExtraction = await runExtraction(desktop, 'desktop-extraction', true);
assert(firstExtraction.rows.length === 3, `expected three extracted parameters, got ${firstExtraction.rows.length}`);
assert(firstExtraction.canvas.sampleCount === 121, `expected 121 rendered-position samples, got ${firstExtraction.canvas.sampleCount}`);
for (const row of firstExtraction.rows) {
  assert(Number.isFinite(row.learned) && Number.isFinite(row.truth) && Number.isFinite(row.errorPercent), `non-numeric extraction row ${row.parameter}`);
  assert(row.errorPercent < 3, `${row.parameter} extraction error unusually high: ${row.errorPercent}%`);
}
assert(/fit rmse [\d.]+ mm · computed in [\d.]+ ms/.test(firstExtraction.status), `unexpected extraction status: ${firstExtraction.status}`);
assert((await desktop.locator('.signal-plot').count()) === 5, 'fit trace, spectrum, autocorrelation, convergence, and residual plots are not all visible');
assert((await desktop.locator('.fit-trace-plot path').count()) === 2, 'fit trace does not contain observed and reconstructed paths');
const fitConfidence = numeric(await desktop.locator('[data-metric="fit-confidence"] strong').innerText());
const measuredFrequencyText = await desktop.locator('[data-metric="measured-frequency"] strong').innerText();
assert(fitConfidence > 99, `fit confidence implausibly low for clean rendered extraction: ${fitConfidence}`);
assert(/Hz/.test(measuredFrequencyText), `derived measured frequency missing: ${measuredFrequencyText}`);
assert((await desktop.locator('.optimizer-note').first().innerText()).includes('iterations'), 'optimizer iteration transparency is missing');
const sensitivityNotes = await desktop.locator('.sensitivity-note').allInnerTexts();
assert(sensitivityNotes.length === 3, 'parameter sensitivity notes are incomplete');
for (const note of sensitivityNotes) {
  const sensitivityPercent = numeric(note);
  assert(sensitivityPercent > 0 && sensitivityPercent < 2, `implausible local sensitivity: ${note}`);
}

await desktop.getByRole('button', { name: 'new hidden mechanism' }).click();
await desktop.waitForFunction(() =>
  document.querySelector('[data-testid="watch-learn-button"]')?.textContent?.includes('watch and learn'),
);
const secondExtraction = await runExtraction(desktop, 'desktop-extraction-second', false);
const firstTruth = firstExtraction.rows.map((row) => row.truth.toFixed(6)).join(',');
const secondTruth = secondExtraction.rows.map((row) => row.truth.toFixed(6)).join(',');
assert(firstTruth !== secondTruth, 'hidden truth did not change between extraction runs; results may be hardcoded');
summary.extraction = {
  first: firstExtraction,
  second: secondExtraction,
  truthsDiffer: true,
};

const cartBase = await measureMotion(desktop, { mechanism: 'spring-cart' });
summary.screenshots.push(await screenshot(desktop, 'desktop-playground.png'));
const cartStiff = await measureMotion(desktop, { mechanism: 'spring-cart', param: 'stiffness', value: 82 });
const cartMass = await measureMotion(desktop, { mechanism: 'spring-cart', param: 'mass', value: 3.2 });
const cartDamping = await measureMotion(desktop, { mechanism: 'spring-cart', param: 'damping', value: 5 });
const pendulumBase = await measureMotion(desktop, { mechanism: 'pendulum' });
const pendulumMoon = await measureMotion(desktop, { mechanism: 'pendulum', param: 'gravity', value: 1.62 });
const projectileBase = await measureMotion(desktop, { mechanism: 'projectile-drag' });
const projectileHighDrag = await measureMotion(desktop, { mechanism: 'projectile-drag', param: 'dragCoefficient', value: 1.2 });
summary.playground = {
  cartBase,
  cartStiff,
  cartMass,
  cartDamping,
  pendulumBase,
  pendulumMoon,
  projectileBase,
  projectileHighDrag,
  deltas: {
    stiffness: distance(cartBase.state, cartStiff.state),
    mass: distance(cartBase.state, cartMass.state),
    damping: distance(cartBase.state, cartDamping.state),
    gravity: distance(pendulumBase.state, pendulumMoon.state),
    drag: distance(projectileBase.state, projectileHighDrag.state),
  },
};
assert(summary.playground.deltas.stiffness > 0.15, `stiffness slider effect too small: ${summary.playground.deltas.stiffness}`);
assert(summary.playground.deltas.mass > 0.15, `mass slider effect too small: ${summary.playground.deltas.mass}`);
assert(summary.playground.deltas.damping > 0.12, `damping slider effect too small: ${summary.playground.deltas.damping}`);
assert(summary.playground.deltas.gravity > 0.25, `gravity slider effect too small: ${summary.playground.deltas.gravity}`);
assert(summary.playground.deltas.drag > 1.0, `projectile drag coefficient effect too small: ${summary.playground.deltas.drag}`);

await desktop.goto(baseUrl, { waitUntil: 'networkidle' });
await desktop.locator('#playground-title').scrollIntoViewIfNeeded();
const mechanismReports = {};
for (const mechanism of ['spring-cart', 'pendulum', 'double-pendulum', 'cart-pole', 'coupled-oscillators', 'suspension', 'projectile-drag']) {
  await desktop.locator(`[data-mechanism="${mechanism}"]`).click();
  await desktop.waitForTimeout(700);
  const state = await readCanvasState(desktop, 'playground-canvas');
  assert(state.state.every(Number.isFinite), `${mechanism} playground state became non-finite`);
  assert(state.time > 0.2, `${mechanism} playground did not advance within a fraction of a second`);
  assert(state.phaseSamples > 4, `${mechanism} phase portrait did not accumulate integrated samples: ${state.phaseSamples}`);
  assert(Number.isFinite(state.energy) && state.energy >= 0, `${mechanism} mechanical energy became invalid: ${state.energy}`);
  assert(Math.abs(state.energy - state.energyKinetic - state.energyPotential) < 2e-6, `${mechanism} energy decomposition does not sum to the total`);
  assert(state.energyKinetic >= -1e-6 && state.energyPotential >= -1e-6, `${mechanism} energy decomposition became negative`);
  assert(state.energySamples > 4, `${mechanism} energy trace did not accumulate integrated samples: ${state.energySamples}`);
  mechanismReports[mechanism] = {
    state,
    sliderCount: await desktop.locator('[data-param]').count(),
  };
}
assert(mechanismReports['cart-pole'].sliderCount >= 8, `cart-pole playground lacks parameter depth: ${mechanismReports['cart-pole'].sliderCount}`);
assert(mechanismReports['projectile-drag'].sliderCount >= 7, `projectile playground lacks aerodynamic depth: ${mechanismReports['projectile-drag'].sliderCount}`);
summary.screenshots.push(await screenshot(desktop, 'desktop-playground-projectile.png'));

assert(await desktop.locator('[data-testid="sound-toggle"]').isDisabled(), 'projectile flight should not pretend to have equilibrium ticks');
await desktop.locator('[data-mechanism="pendulum"]').click();
await desktop.waitForTimeout(180);
assert(await desktop.locator('[data-testid="sound-toggle"]').isEnabled(), 'sound toggle did not re-enable for pendulum');
const silentTickCount = Number(await desktop.locator('[data-testid="playground-canvas"]').evaluate((element) => element.dataset.tickCount ?? '0'));
assert(silentTickCount === 0, `equilibrium ticks fired while sound was off: ${silentTickCount}`);
await desktop.locator('[data-testid="sound-toggle"]').click();
assert((await desktop.locator('[data-testid="sound-toggle"]').getAttribute('aria-pressed')) === 'true', 'sound toggle did not switch on');
await desktop.waitForTimeout(2600);
const enabledTickCount = Number(await desktop.locator('[data-testid="playground-canvas"]').evaluate((element) => element.dataset.tickCount ?? '0'));
assert(enabledTickCount > 0, 'no equilibrium tick fired after enabling sound');
await desktop.locator('[data-testid="sound-toggle"]').click();
await desktop.waitForTimeout(1500);
const disabledTickCount = Number(await desktop.locator('[data-testid="playground-canvas"]').evaluate((element) => element.dataset.tickCount ?? '0'));
assert(disabledTickCount === enabledTickCount, `ticks continued after sound was disabled: ${enabledTickCount} -> ${disabledTickCount}`);
summary.soundTicks = { silentTickCount, enabledTickCount, disabledTickCount };

const directDragReports = {};
for (const [mechanism, dx, dy] of [
  ['spring-cart', 100, 0],
  ['pendulum', -110, -25],
  ['double-pendulum', 80, -90],
  ['cart-pole', 90, -50],
  ['coupled-oscillators', 100, 0],
  ['suspension', 0, -70],
]) {
  directDragReports[mechanism] = await verifyDirectDrag(desktop, mechanism, dx, dy);
}
summary.playground.directDrag = directDragReports;
summary.screenshots.push(await screenshot(desktop, 'desktop-playground-direct-drag.png'));

const scenarioReports = {};
for (const scenario of ['swing', 'bridge', 'clock', 'paper-plane', 'resonant-road']) {
  await desktop.locator(`[data-scenario="${scenario}"]`).click();
  await desktop.waitForTimeout(650);
  assert(await desktop.locator(`[data-scenario="${scenario}"]`).getAttribute('aria-pressed') === 'true', `${scenario} preset did not expose its active state`);
  const state = await readCanvasState(desktop, 'playground-canvas');
  assert(state.state.every(Number.isFinite), `${scenario} preset state became non-finite`);
  assert(state.time > 0.15, `${scenario} preset did not respond immediately`);
  scenarioReports[scenario] = state;
}
assert(Math.abs(scenarioReports['paper-plane'].state[5] - 10 * Math.cos(32 * Math.PI / 180)) < 0.01, `paper plane launch vx mismatch: ${scenarioReports['paper-plane'].state[5]}`);
assert(Math.abs(scenarioReports['paper-plane'].state[6] - 10 * Math.sin(32 * Math.PI / 180)) < 0.01, `paper plane launch vy mismatch: ${scenarioReports['paper-plane'].state[6]}`);
await desktop.locator('[data-param="stiffness"] input').fill('70');
assert(await desktop.locator('[data-scenario="resonant-road"]').getAttribute('aria-pressed') === 'false', 'active preset did not clear after a parameter edit');
summary.playground.mechanisms = mechanismReports;
summary.playground.scenarios = scenarioReports;
await desktop.locator('[data-mechanism="spring-cart"]').click();
await desktop.waitForTimeout(300);
const springEnergyInitial = await readCanvasState(desktop, 'playground-canvas');
await desktop.waitForTimeout(1500);
const springEnergyLater = await readCanvasState(desktop, 'playground-canvas');
assert(springEnergyLater.energy < springEnergyInitial.energy * 0.8, `damped spring-cart mechanical energy did not decay honestly: ${springEnergyInitial.energy} -> ${springEnergyLater.energy}`);
summary.playground.energyDecay = {
  initial: springEnergyInitial.energy,
  later: springEnergyLater.energy,
  ratio: springEnergyLater.energy / springEnergyInitial.energy,
  initialKinetic: springEnergyInitial.energyKinetic,
  initialPotential: springEnergyInitial.energyPotential,
  laterKinetic: springEnergyLater.energyKinetic,
  laterPotential: springEnergyLater.energyPotential,
};

const pauseToggle = desktop.getByRole('button', { name: 'pause motion' });
await pauseToggle.click();
await desktop.waitForTimeout(120);
const pausedFirst = await readCanvasState(desktop, 'playground-canvas');
await desktop.waitForTimeout(450);
const pausedSecond = await readCanvasState(desktop, 'playground-canvas');
assert(Math.abs(pausedSecond.time - pausedFirst.time) < 0.001, `playground pause did not stop integration: ${pausedFirst.time} -> ${pausedSecond.time}`);
const keyboardImpulses = {};
for (const [mechanism, key, index, expected] of [
  ['spring-cart', 'ArrowRight', 1, 0.34],
  ['pendulum', 'ArrowRight', 1, 0.52],
  ['double-pendulum', 'ArrowRight', 1, 0.52],
  ['cart-pole', 'ArrowRight', 3, 0.52],
  ['coupled-oscillators', 'ArrowRight', 1, 0.34],
  ['suspension', 'ArrowUp', 1, 0.34],
]) {
  await desktop.locator(`[data-mechanism="${mechanism}"]`).click();
  await desktop.waitForTimeout(80);
  const beforeImpulse = await readCanvasState(desktop, 'playground-canvas');
  await desktop.locator('[data-testid="playground-canvas"]').focus();
  await desktop.keyboard.press(key);
  await desktop.waitForTimeout(30);
  const afterImpulse = await readCanvasState(desktop, 'playground-canvas');
  const delta = afterImpulse.state[index] - beforeImpulse.state[index];
  assert(Math.abs(delta - expected) < 0.001, `${mechanism} keyboard impulse mismatch: ${delta} vs ${expected}`);
  keyboardImpulses[mechanism] = { key, delta };
}
summary.playground.keyboardImpulses = keyboardImpulses;
await desktop.locator('[data-mechanism="spring-cart"]').click();
await desktop.waitForTimeout(100);
const beforeResume = await readCanvasState(desktop, 'playground-canvas');
await desktop.getByRole('button', { name: 'run motion' }).click();
await desktop.waitForTimeout(500);
const resumed = await readCanvasState(desktop, 'playground-canvas');
assert(resumed.time > beforeResume.time + 0.15, `playground resume did not restart integration: ${beforeResume.time} -> ${resumed.time}`);
summary.playground.pause = {
  pausedFirst,
  pausedSecond,
  resumed,
};

const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
watchConsole(mobile, 'mobile');
await mobile.goto(baseUrl, { waitUntil: 'networkidle' });
await mobile.waitForTimeout(700);
summary.screenshots.push(await screenshot(mobile, 'mobile-hero.png'));
let layout = await mobile.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
}));
assert(layout.scrollWidth <= layout.clientWidth + 1, `mobile horizontal overflow at hero: ${JSON.stringify(layout)}`);

await mobile.locator('[data-testid="watch-learn-button"]').scrollIntoViewIfNeeded();
summary.screenshots.push(await screenshot(mobile, 'mobile-extraction-control.png'));
const buttonBox = await mobile.locator('[data-testid="watch-learn-button"]').boundingBox();
assert(buttonBox && buttonBox.height >= 42 && buttonBox.width >= 240, `mobile extraction button too small: ${JSON.stringify(buttonBox)}`);
await mobile.locator('[data-testid="watch-learn-button"]').tap();
await mobile.waitForTimeout(650);
const mobileCanvasPosition = await mobile.locator('[data-testid="extraction-canvas"]').evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom, visible: rect.bottom > 0 && rect.top < window.innerHeight };
});
assert(mobileCanvasPosition.visible, `mobile extraction canvas did not scroll into view: ${JSON.stringify(mobileCanvasPosition)}`);
summary.screenshots.push(await screenshot(mobile, 'mobile-extraction-autoscroll.png'));
await mobile.waitForSelector('[data-testid="extraction-results"]', { timeout: 9500 });
await mobile.locator('[data-testid="extraction-canvas"]').scrollIntoViewIfNeeded();
summary.screenshots.push(await screenshot(mobile, 'mobile-extraction-reconstruction.png'));
await mobile.locator('[data-testid="analysis-reveal"]').scrollIntoViewIfNeeded();
summary.screenshots.push(await screenshot(mobile, 'mobile-analysis.png'));

await mobile.locator('#playground-title').scrollIntoViewIfNeeded();
await mobile.waitForTimeout(250);
summary.screenshots.push(await screenshot(mobile, 'mobile-playground.png'));
layout = await mobile.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
}));
assert(layout.scrollWidth <= layout.clientWidth + 1, `mobile horizontal overflow: ${JSON.stringify(layout)}`);

await mobile.locator('[data-mechanism="suspension"]').tap();
await mobile.locator('[data-testid="playground-canvas"]').evaluate((element) => element.scrollIntoView({ block: 'center' }));
await mobile.waitForTimeout(700);
await mobile.getByRole('button', { name: 'pause motion' }).evaluate((element) => element.click());
const touchCanvas = mobile.locator('[data-testid="playground-canvas"]');
const touchBefore = await touchCanvas.evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return {
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    state: String(element.dataset.state ?? '').split(',').map(Number),
    scrollY: window.scrollY,
  };
});
const suspensionScale = Math.max(190, Math.min(touchBefore.rect.height * 0.72, touchBefore.rect.width * 0.72, 360));
const touchX = touchBefore.rect.x + touchBefore.rect.width * 0.5;
const touchY = touchBefore.rect.y + touchBefore.rect.height * 0.38 - touchBefore.state[0] * suspensionScale;
const cdp = await mobile.context().newCDPSession(mobile);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchX, y: touchY, id: 1 }] });
for (let step = 1; step <= 8; step += 1) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touchX, y: touchY - step * 8, id: 1 }] });
}
await mobile.waitForTimeout(80);
const touchDuring = await touchCanvas.evaluate((element) => ({
  state: String(element.dataset.state ?? '').split(',').map(Number),
  interaction: element.dataset.interaction,
  scrollY: window.scrollY,
}));
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await mobile.waitForTimeout(120);
const touchAfter = await touchCanvas.evaluate((element) => ({
  interaction: element.dataset.interaction,
  scrollY: window.scrollY,
}));
assert(touchDuring.interaction === 'dragging' && touchAfter.interaction === 'released', `mobile touch drag did not control the suspension: ${touchDuring.interaction}/${touchAfter.interaction}`);
assert(distance(touchBefore.state, touchDuring.state) > 0.03, `mobile touch drag did not measurably change suspension state: ${touchBefore.state} -> ${touchDuring.state}`);
assert(Math.abs(touchDuring.scrollY - touchBefore.scrollY) < 2, `mobile body drag scrolled the page: ${touchBefore.scrollY} -> ${touchDuring.scrollY}`);

const emptyX = touchBefore.rect.x + 35;
const emptyY = touchBefore.rect.y + 45;
const scrollBeforeEmptyTouch = await mobile.evaluate(() => window.scrollY);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: emptyX, y: emptyY, id: 2 }] });
for (let step = 1; step <= 8; step += 1) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: emptyX, y: emptyY - step * 12, id: 2 }] });
}
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await mobile.waitForTimeout(150);
const scrollAfterEmptyTouch = await mobile.evaluate(() => window.scrollY);
assert(scrollAfterEmptyTouch > scrollBeforeEmptyTouch + 20, `mobile empty-canvas touch did not preserve page scrolling: ${scrollBeforeEmptyTouch} -> ${scrollAfterEmptyTouch}`);
summary.mobile = {
  layout,
  extractionButton: buttonBox,
  extractionCanvasPosition: mobileCanvasPosition,
  touchDrag: {
    before: touchBefore.state,
    during: touchDuring.state,
    scrollDelta: touchDuring.scrollY - touchBefore.scrollY,
    emptyCanvasScrollDelta: scrollAfterEmptyTouch - scrollBeforeEmptyTouch,
  },
};

const distAssets = path.join(rootDir, 'dist', 'assets');
if (fs.existsSync(distAssets)) {
  const jsAssets = fs.readdirSync(distAssets).filter((file) => file.endsWith('.js'));
  const largest = jsAssets
    .map((file) => ({ file, bytes: fs.statSync(path.join(distAssets, file)).size }))
    .sort((a, b) => b.bytes - a.bytes)[0];
  if (largest) {
    summary.bundle = { largest, under250Kb: largest.bytes < 250 * 1024 };
    assert(largest.bytes < 250 * 1024, `largest bundle exceeds 250 KiB: ${largest.bytes}`);
  }
}

assert(consoleErrors.length === 0, `console errors encountered: ${JSON.stringify(consoleErrors)}`);

fs.writeFileSync(path.join(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({
  ok: true,
  heroStateDelta: summary.hero.stateDelta,
  heroDragDelta: distance(summary.heroDrag.before, summary.heroDrag.during),
  extraction: firstExtraction.rows.map((row) => ({
    parameter: row.parameter,
    learned: row.learned,
    truth: row.truth,
    errorPercent: row.errorPercent,
  })),
  secondTruth,
  sliderDeltas: summary.playground.deltas,
  directDragDeltas: Object.fromEntries(Object.entries(directDragReports).map(([key, value]) => [key, distance(value.before, value.during)])),
  liveEstimates: firstExtraction.liveEstimates,
  mechanisms: Object.fromEntries(Object.entries(mechanismReports).map(([key, value]) => [key, {
    time: value.state.time,
    state: value.state.state,
    sliderCount: value.sliderCount,
  }])),
  scenarios: Object.fromEntries(Object.entries(scenarioReports).map(([key, value]) => [key, value.state])),
  soundTicks: summary.soundTicks,
  mobileLayout: layout,
  mobileExtractionCanvasPosition: mobileCanvasPosition,
  mobileTouchDrag: summary.mobile.touchDrag,
  bundle: summary.bundle,
  screenshots: summary.screenshots.map((file) => path.basename(file)),
  consoleErrors: consoleErrors.length,
}, null, 2));

await browser.close();
