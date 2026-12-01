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
  await page.waitForTimeout(250);
  assert((await page.locator('.residual-plot').count()) === 1, 'final residual plot is missing');
  const rows = await parseExtractionRows(page);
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
for (const voice of ['double-pendulum', 'cart-pole', 'coupled-oscillators', 'suspension', 'projectile-drag']) {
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
assert((await desktop.locator('.signal-plot').count()) === 4, 'spectrum, autocorrelation, convergence, and residual plots are not all visible');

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
  mechanismReports[mechanism] = {
    state,
    sliderCount: await desktop.locator('[data-param]').count(),
  };
}
assert(mechanismReports['cart-pole'].sliderCount >= 8, `cart-pole playground lacks parameter depth: ${mechanismReports['cart-pole'].sliderCount}`);
assert(mechanismReports['projectile-drag'].sliderCount >= 7, `projectile playground lacks aerodynamic depth: ${mechanismReports['projectile-drag'].sliderCount}`);
summary.screenshots.push(await screenshot(desktop, 'desktop-playground-projectile.png'));

const scenarioReports = {};
for (const scenario of ['swing', 'bridge', 'clock', 'paper-plane', 'resonant-road']) {
  await desktop.locator(`[data-scenario="${scenario}"]`).click();
  await desktop.waitForTimeout(650);
  const state = await readCanvasState(desktop, 'playground-canvas');
  assert(state.state.every(Number.isFinite), `${scenario} preset state became non-finite`);
  assert(state.time > 0.15, `${scenario} preset did not respond immediately`);
  scenarioReports[scenario] = state;
}
assert(Math.abs(scenarioReports['paper-plane'].state[5] - 10 * Math.cos(32 * Math.PI / 180)) < 0.01, `paper plane launch vx mismatch: ${scenarioReports['paper-plane'].state[5]}`);
assert(Math.abs(scenarioReports['paper-plane'].state[6] - 10 * Math.sin(32 * Math.PI / 180)) < 0.01, `paper plane launch vy mismatch: ${scenarioReports['paper-plane'].state[6]}`);
summary.playground.mechanisms = mechanismReports;
summary.playground.scenarios = scenarioReports;
await desktop.locator('[data-mechanism="spring-cart"]').click();
await desktop.waitForTimeout(350);

const pauseToggle = desktop.getByRole('button', { name: 'pause motion' });
await pauseToggle.click();
await desktop.waitForTimeout(120);
const pausedFirst = await readCanvasState(desktop, 'playground-canvas');
await desktop.waitForTimeout(450);
const pausedSecond = await readCanvasState(desktop, 'playground-canvas');
assert(Math.abs(pausedSecond.time - pausedFirst.time) < 0.001, `playground pause did not stop integration: ${pausedFirst.time} -> ${pausedSecond.time}`);
await desktop.getByRole('button', { name: 'run motion' }).click();
await desktop.waitForTimeout(500);
const resumed = await readCanvasState(desktop, 'playground-canvas');
assert(resumed.time > pausedSecond.time + 0.15, `playground resume did not restart integration: ${pausedSecond.time} -> ${resumed.time}`);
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
summary.mobile = { layout, extractionButton: buttonBox, extractionCanvasPosition: mobileCanvasPosition };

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
  extraction: firstExtraction.rows.map((row) => ({
    parameter: row.parameter,
    learned: row.learned,
    truth: row.truth,
    errorPercent: row.errorPercent,
  })),
  secondTruth,
  sliderDeltas: summary.playground.deltas,
  liveEstimates: firstExtraction.liveEstimates,
  mechanisms: Object.fromEntries(Object.entries(mechanismReports).map(([key, value]) => [key, {
    time: value.state.time,
    state: value.state.state,
    sliderCount: value.sliderCount,
  }])),
  scenarios: Object.fromEntries(Object.entries(scenarioReports).map(([key, value]) => [key, value.state])),
  mobileLayout: layout,
  mobileExtractionCanvasPosition: mobileCanvasPosition,
  bundle: summary.bundle,
  screenshots: summary.screenshots.map((file) => path.basename(file)),
  consoleErrors: consoleErrors.length,
}, null, 2));

await browser.close();
