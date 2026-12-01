import {
  DOUBLE_PENDULUM_LENGTHS_M,
  PENDULUM_LENGTH_M,
  type MechanismId,
} from '../physics/mechanisms';

export const palette = {
  paper: '#f3e9da',
  paperDeep: '#eadbc5',
  ink: '#2d2924',
  inkSoft: 'rgba(45, 41, 36, 0.56)',
  inkFaint: 'rgba(45, 41, 36, 0.18)',
  terracotta: '#d9825b',
  terracottaDeep: '#ad6041',
  leaf: '#708b5f',
  leafDeep: '#4f6f43',
  cream: '#fff8ed',
  gold: '#c49a51',
};

export interface CanvasMetrics {
  width: number;
  height: number;
  dpr: number;
}

export function resizeCanvas(canvas: HTMLCanvasElement): CanvasMetrics {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  return { width, height, dpr };
}

export function prepareContext(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; metrics: CanvasMetrics } {
  const metrics = resizeCanvas(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2d canvas context unavailable');
  }
  ctx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  return { ctx, metrics };
}

export function clearCanvas(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
}

export function springScale(width: number, height: number): number {
  return Math.max(145, Math.min(width * 0.43, height * 1.15, 430));
}

export function pendulumScale(width: number, height: number): number {
  return Math.max(150, Math.min(width / 1.55, height / 1.38, 390));
}

export function doublePendulumScale(width: number, height: number): number {
  return Math.max(155, Math.min(width / 1.82, height / 1.92, 420));
}

function strokePath(ctx: CanvasRenderingContext2D, color: string, width: number, draw: () => void): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  draw();
  ctx.stroke();
  ctx.restore();
}

function drawSpring(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  coils: number,
  amplitude: number,
  color: string,
  lineWidth: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 2) {
    return;
  }
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;
  const lead = Math.min(16, length * 0.12);
  const springStart = lead;
  const springEnd = length - lead;
  const springLength = Math.max(1, springEnd - springStart);
  const steps = coils * 2;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 + ux * springStart, y1 + uy * springStart);
  for (let index = 0; index <= steps; index += 1) {
    const along = springStart + (springLength * index) / steps;
    const sideways = index === 0 || index === steps ? 0 : (index % 2 === 0 ? -amplitude : amplitude);
    ctx.lineTo(x1 + ux * along + nx * sideways, y1 + uy * along + ny * sideways);
  }
  ctx.lineTo(x1 + ux * springEnd, y1 + uy * springEnd);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function drawTrail(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  color: string,
  maxWidth: number,
): void {
  if (points.length < 2) {
    return;
  }
  ctx.save();
  for (let index = 1; index < points.length; index += 1) {
    const age = index / points.length;
    ctx.strokeStyle = color.replace('ALPHA', String(0.055 + age * 0.38));
    ctx.lineWidth = maxWidth * (0.35 + age * 0.65);
    ctx.beginPath();
    ctx.moveTo(points[index - 1].x, points[index - 1].y);
    ctx.lineTo(points[index].x, points[index].y);
    ctx.stroke();
  }
  ctx.restore();
}

function circle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  fill: string,
  stroke = 'rgba(45, 41, 36, 0.32)',
  lineWidth = 1.4,
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(78, 53, 31, 0.18)';
  ctx.shadowBlur = radius * 0.7;
  ctx.shadowOffsetY = radius * 0.18;
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.stroke();
  ctx.restore();
}

export interface CartRenderOptions {
  trail?: Array<{ x: number; y: number }>;
  samplePoints?: Array<{ x: number; y: number; active?: boolean }>;
  reconstructionX?: number | null;
  impulseAlpha?: number;
  label?: string;
}

export function cartGeometry(width: number, height: number): {
  railY: number;
  anchorX: number;
  equilibriumX: number;
  scale: number;
} {
  return {
    railY: height * 0.56,
    anchorX: width * 0.13,
    equilibriumX: width * 0.58,
    scale: springScale(width, height),
  };
}

export function cartPosition(xMeters: number, width: number, height: number): { x: number; y: number; scale: number } {
  const geometry = cartGeometry(width, height);
  return {
    x: geometry.equilibriumX + xMeters * geometry.scale,
    y: geometry.railY,
    scale: geometry.scale,
  };
}

export function drawSpringCart(
  ctx: CanvasRenderingContext2D,
  xMeters: number,
  width: number,
  height: number,
  options: CartRenderOptions = {},
): void {
  const geometry = cartGeometry(width, height);
  const cartX = geometry.equilibriumX + xMeters * geometry.scale;
  const cartY = geometry.railY;
  const cartWidth = Math.max(48, Math.min(width * 0.085, 82));
  const cartHeight = Math.max(32, Math.min(height * 0.088, 52));

  if (options.trail && options.trail.length > 0) {
    const trailLength = options.trail.length;
    ctx.save();
    options.trail.forEach((point, index) => {
      const age = (index + 1) / trailLength;
      const alpha = 0.035 + age * 0.26;
      const radius = 1.8 + age * 3.2;
      ctx.fillStyle = `rgba(217, 130, 91, ${alpha})`;
      ctx.beginPath();
      ctx.arc(point.x, cartY - cartHeight * 1.22, radius, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  strokePath(ctx, palette.inkFaint, 2.2, () => {
    ctx.moveTo(width * 0.08, cartY + cartHeight * 0.68);
    ctx.lineTo(width * 0.92, cartY + cartHeight * 0.68);
  });

  for (let tick = 0; tick < 18; tick += 1) {
    const x = width * 0.09 + (width * 0.82 * tick) / 17;
    strokePath(ctx, 'rgba(45, 41, 36, 0.11)', 1.2, () => {
      ctx.moveTo(x, cartY + cartHeight * 0.68);
      ctx.lineTo(x - 4, cartY + cartHeight * 0.68 + 7);
    });
  }

  circle(ctx, geometry.anchorX, cartY - 2, 7, palette.leaf, 'rgba(45,41,36,0.28)', 1.2);
  drawSpring(
    ctx,
    geometry.anchorX + 7,
    cartY - 2,
    cartX - cartWidth * 0.5,
    cartY - 2,
    9,
    Math.max(8, height * 0.022),
    palette.terracotta,
    3.4,
  );

  const damperY = cartY + cartHeight * 0.46;
  strokePath(ctx, 'rgba(112, 139, 95, 0.42)', 5.5, () => {
    ctx.moveTo(geometry.anchorX + 3, damperY);
    ctx.lineTo(cartX - cartWidth * 0.42, damperY);
  });
  strokePath(ctx, palette.leafDeep, 2.2, () => {
    ctx.moveTo(cartX - cartWidth * 0.42, damperY - 7);
    ctx.lineTo(cartX - cartWidth * 0.42, damperY + 7);
  });

  ctx.save();
  ctx.shadowColor = 'rgba(78, 53, 31, 0.2)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 7;
  ctx.fillStyle = palette.cream;
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(cartX - cartWidth / 2, cartY - cartHeight / 2, cartWidth, cartHeight, 13);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.stroke();
  ctx.fillStyle = palette.terracotta;
  ctx.beginPath();
  ctx.arc(cartX, cartY, Math.min(8, cartHeight * 0.2), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (typeof options.reconstructionX === 'number') {
    const reconstructionX = geometry.equilibriumX + options.reconstructionX * geometry.scale;
    ctx.save();
    ctx.strokeStyle = palette.leafDeep;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.roundRect(reconstructionX - cartWidth / 2, cartY - cartHeight / 2 + 5, cartWidth, cartHeight, 13);
    ctx.stroke();
    ctx.restore();
  }

  if (options.samplePoints) {
    for (const point of options.samplePoints) {
      ctx.save();
      ctx.fillStyle = point.active ? palette.leaf : 'rgba(112, 139, 95, 0.32)';
      ctx.beginPath();
      ctx.arc(point.x, point.y, point.active ? 3.2 : 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  if (options.impulseAlpha && options.impulseAlpha > 0) {
    const alpha = Math.min(1, options.impulseAlpha);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = palette.gold;
    ctx.fillStyle = palette.gold;
    ctx.lineWidth = 4;
    const startX = cartX - cartWidth * 0.86;
    const endX = cartX - cartWidth * 0.2;
    const arrowY = cartY - cartHeight * 1.05;
    ctx.beginPath();
    ctx.moveTo(startX, arrowY);
    ctx.lineTo(endX, arrowY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(endX, arrowY);
    ctx.lineTo(endX - 9, arrowY - 5);
    ctx.lineTo(endX - 9, arrowY + 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

export interface PendulumRenderOptions {
  trail?: Array<{ x: number; y: number }>;
  ghostTheta?: number | null;
  lengthMeters?: number;
}

export function pendulumPosition(
  theta: number,
  width: number,
  height: number,
  lengthMeters = PENDULUM_LENGTH_M,
): { pivotX: number; pivotY: number; bobX: number; bobY: number; scale: number } {
  const scale = pendulumScale(width, height);
  const pivotX = width * 0.5;
  const pivotY = height * 0.18;
  const length = lengthMeters * scale;
  return {
    pivotX,
    pivotY,
    bobX: pivotX + Math.sin(theta) * length,
    bobY: pivotY + Math.cos(theta) * length,
    scale,
  };
}

export function drawPendulum(
  ctx: CanvasRenderingContext2D,
  theta: number,
  width: number,
  height: number,
  options: PendulumRenderOptions = {},
): void {
  const position = pendulumPosition(theta, width, height, options.lengthMeters);
  const radius = Math.max(18, Math.min(width, height) * 0.052);

  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(112, 139, 95, ALPHA)', 4.6);
  }

  strokePath(ctx, 'rgba(45, 41, 36, 0.12)', 2, () => {
    ctx.arc(position.pivotX, position.pivotY, (options.lengthMeters ?? PENDULUM_LENGTH_M) * position.scale, Math.PI * 0.18, Math.PI * 0.82);
  });

  if (typeof options.ghostTheta === 'number') {
    const ghost = pendulumPosition(options.ghostTheta, width, height, options.lengthMeters);
    strokePath(ctx, 'rgba(112, 139, 95, 0.34)', 3, () => {
      ctx.moveTo(position.pivotX, position.pivotY);
      ctx.lineTo(ghost.bobX, ghost.bobY);
    });
    circle(ctx, ghost.bobX, ghost.bobY, radius * 0.74, 'rgba(112,139,95,0.18)', palette.leafDeep, 1.5);
  }

  strokePath(ctx, palette.ink, Math.max(4, width * 0.006), () => {
    ctx.moveTo(position.pivotX, position.pivotY);
    ctx.lineTo(position.bobX, position.bobY);
  });
  circle(ctx, position.pivotX, position.pivotY, 8, palette.leaf);
  circle(ctx, position.bobX, position.bobY, radius, palette.terracotta);
}

export interface DoublePendulumRenderOptions {
  trail?: Array<{ x: number; y: number }>;
  quiet?: boolean;
}

export function doublePendulumPositions(
  state: readonly number[],
  width: number,
  height: number,
): { pivotX: number; pivotY: number; x1: number; y1: number; x2: number; y2: number; scale: number } {
  const [theta1, , theta2] = state;
  const [l1, l2] = DOUBLE_PENDULUM_LENGTHS_M;
  const scale = doublePendulumScale(width, height);
  const pivotX = width * 0.5;
  const pivotY = height * 0.24;
  const x1 = pivotX + Math.sin(theta1) * l1 * scale;
  const y1 = pivotY + Math.cos(theta1) * l1 * scale;
  const x2 = x1 + Math.sin(theta2) * l2 * scale;
  const y2 = y1 + Math.cos(theta2) * l2 * scale;
  return { pivotX, pivotY, x1, y1, x2, y2, scale };
}

export function drawDoublePendulum(
  ctx: CanvasRenderingContext2D,
  state: readonly number[],
  width: number,
  height: number,
  options: DoublePendulumRenderOptions = {},
): void {
  const position = doublePendulumPositions(state, width, height);
  const baseRadius = Math.max(12, Math.min(width, height) * (options.quiet ? 0.035 : 0.041));

  const reachRadius = (DOUBLE_PENDULUM_LENGTHS_M[0] + DOUBLE_PENDULUM_LENGTHS_M[1]) * position.scale;
  ctx.save();
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.055)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(position.pivotX, position.pivotY, reachRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.075)';
  for (let tick = 0; tick < 24; tick += 1) {
    const angle = (tick / 24) * Math.PI * 2;
    const inner = reachRadius - (tick % 2 === 0 ? 8 : 4);
    ctx.beginPath();
    ctx.moveTo(position.pivotX + Math.cos(angle) * inner, position.pivotY + Math.sin(angle) * inner);
    ctx.lineTo(position.pivotX + Math.cos(angle) * reachRadius, position.pivotY + Math.sin(angle) * reachRadius);
    ctx.stroke();
  }
  ctx.restore();

  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(217, 130, 91, ALPHA)', 5);
  }

  strokePath(ctx, 'rgba(45,41,36,0.16)', 1.8, () => {
    ctx.arc(position.pivotX, position.pivotY, 18, 0, Math.PI * 2);
  });
  strokePath(ctx, palette.ink, Math.max(4.4, width * 0.0058), () => {
    ctx.moveTo(position.pivotX, position.pivotY);
    ctx.lineTo(position.x1, position.y1);
  });
  strokePath(ctx, palette.ink, Math.max(3.8, width * 0.0048), () => {
    ctx.moveTo(position.x1, position.y1);
    ctx.lineTo(position.x2, position.y2);
  });

  circle(ctx, position.pivotX, position.pivotY, 7.5, palette.leaf);
  circle(ctx, position.x1, position.y1, baseRadius * 0.78, palette.leaf);
  circle(ctx, position.x2, position.y2, baseRadius, palette.terracotta);
}

export function cartPolePositions(
  state: readonly number[],
  width: number,
  height: number,
  poleLength = 0.72,
): { cartX: number; cartY: number; endX: number; endY: number; scale: number } {
  const [x, , theta] = state;
  const scale = Math.max(135, Math.min(width * 0.32, height * 0.56, 310));
  const cartX = width * 0.5 + x * scale;
  const cartY = height * 0.64;
  const length = poleLength * scale;
  return {
    cartX,
    cartY,
    endX: cartX + Math.sin(theta) * length,
    endY: cartY - Math.cos(theta) * length,
    scale,
  };
}

export function drawCartPole(
  ctx: CanvasRenderingContext2D,
  state: readonly number[],
  width: number,
  height: number,
  options: { trail?: Array<{ x: number; y: number }>; poleLength?: number } = {},
): void {
  const position = cartPolePositions(state, width, height, options.poleLength);
  const cartWidth = Math.max(58, Math.min(width * 0.11, 96));
  const cartHeight = Math.max(34, Math.min(height * 0.085, 54));
  const railY = position.cartY + cartHeight * 0.68;
  const anchorX = width * 0.11;

  strokePath(ctx, palette.inkFaint, 2.2, () => {
    ctx.moveTo(width * 0.07, railY);
    ctx.lineTo(width * 0.93, railY);
  });
  for (let tick = 0; tick < 20; tick += 1) {
    const x = width * 0.08 + (width * 0.84 * tick) / 19;
    strokePath(ctx, 'rgba(45, 41, 36, 0.1)', 1.1, () => {
      ctx.moveTo(x, railY);
      ctx.lineTo(x - 4, railY + 7);
    });
  }

  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(217, 130, 91, ALPHA)', 4.8);
  }

  circle(ctx, anchorX, position.cartY - 4, 7, palette.leaf, 'rgba(45,41,36,0.28)', 1.2);
  drawSpring(
    ctx,
    anchorX + 7,
    position.cartY - 4,
    position.cartX - cartWidth * 0.5,
    position.cartY - 4,
    8,
    Math.max(7, height * 0.018),
    'rgba(112, 139, 95, 0.76)',
    3,
  );

  ctx.save();
  ctx.shadowColor = 'rgba(78, 53, 31, 0.2)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 7;
  ctx.fillStyle = palette.cream;
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(position.cartX - cartWidth / 2, position.cartY - cartHeight / 2, cartWidth, cartHeight, 13);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.stroke();
  ctx.restore();

  strokePath(ctx, palette.ink, Math.max(4.2, width * 0.005), () => {
    ctx.moveTo(position.cartX, position.cartY - cartHeight * 0.18);
    ctx.lineTo(position.endX, position.endY);
  });
  circle(ctx, position.cartX, position.cartY - cartHeight * 0.18, 7, palette.leaf);
  circle(ctx, position.endX, position.endY, Math.max(15, Math.min(width, height) * 0.038), palette.terracotta);
}

export function coupledPositions(
  state: readonly number[],
  width: number,
  height: number,
): { x1: number; x2: number; y: number; scale: number } {
  const scale = Math.max(105, Math.min(width * 0.28, 250));
  return {
    x1: width * 0.35 + state[0] * scale,
    x2: width * 0.65 + state[2] * scale,
    y: height * 0.56,
    scale,
  };
}

export function drawCoupledOscillators(
  ctx: CanvasRenderingContext2D,
  state: readonly number[],
  width: number,
  height: number,
  options: { trail?: Array<{ x: number; y: number }> } = {},
): void {
  const position = coupledPositions(state, width, height);
  const cartWidth = Math.max(44, Math.min(width * 0.075, 72));
  const cartHeight = Math.max(30, Math.min(height * 0.076, 46));
  const railY = position.y + cartHeight * 0.74;
  const leftAnchor = width * 0.1;
  const rightAnchor = width * 0.9;

  strokePath(ctx, palette.inkFaint, 2.1, () => {
    ctx.moveTo(width * 0.07, railY);
    ctx.lineTo(width * 0.93, railY);
  });
  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(112, 139, 95, ALPHA)', 4.2);
  }

  circle(ctx, leftAnchor, position.y, 6.5, palette.leaf, 'rgba(45,41,36,0.25)', 1.1);
  circle(ctx, rightAnchor, position.y, 6.5, palette.leaf, 'rgba(45,41,36,0.25)', 1.1);
  drawSpring(ctx, leftAnchor + 7, position.y, position.x1 - cartWidth / 2, position.y, 7, 8, palette.terracotta, 2.7);
  drawSpring(ctx, position.x1 + cartWidth / 2, position.y, position.x2 - cartWidth / 2, position.y, 8, 10, palette.gold, 3.1);
  drawSpring(ctx, position.x2 + cartWidth / 2, position.y, rightAnchor - 7, position.y, 7, 8, palette.terracotta, 2.7);

  for (const [x, color] of [
    [position.x1, palette.leaf],
    [position.x2, palette.terracotta],
  ] as const) {
    ctx.save();
    ctx.shadowColor = 'rgba(78, 53, 31, 0.18)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = palette.cream;
    ctx.strokeStyle = 'rgba(45, 41, 36, 0.34)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x - cartWidth / 2, position.y - cartHeight / 2, cartWidth, cartHeight, 12);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, position.y, Math.min(7, cartHeight * 0.2), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export function suspensionPosition(
  state: readonly number[],
  width: number,
  height: number,
  driveAmplitude = 0.045,
  driveFrequency = 1.05,
): { massX: number; massY: number; baseY: number; scale: number } {
  const [x, , phase] = state;
  const scale = Math.max(190, Math.min(height * 0.72, width * 0.72, 360));
  const base = driveAmplitude * Math.sin(2 * Math.PI * driveFrequency * phase);
  return {
    massX: width * 0.5,
    massY: height * 0.38 - x * scale,
    baseY: height * 0.78 - base * scale,
    scale,
  };
}

export function drawSuspension(
  ctx: CanvasRenderingContext2D,
  state: readonly number[],
  width: number,
  height: number,
  options: { trail?: Array<{ x: number; y: number }>; driveAmplitude?: number; driveFrequency?: number } = {},
): void {
  const position = suspensionPosition(state, width, height, options.driveAmplitude, options.driveFrequency);
  const massWidth = Math.max(72, Math.min(width * 0.16, 124));
  const massHeight = Math.max(42, Math.min(height * 0.105, 68));

  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(217, 130, 91, ALPHA)', 4.4);
  }

  strokePath(ctx, 'rgba(45, 41, 36, 0.12)', 2, () => {
    ctx.moveTo(width * 0.2, height * 0.78);
    ctx.lineTo(width * 0.8, height * 0.78);
  });
  strokePath(ctx, palette.inkFaint, 5, () => {
    ctx.moveTo(position.massX, position.baseY);
    ctx.lineTo(position.massX, position.baseY + 24);
  });
  circle(ctx, position.massX, position.baseY + 28, 18, 'rgba(112,139,95,0.26)', palette.leafDeep, 2);

  drawSpring(
    ctx,
    position.massX,
    position.baseY,
    position.massX,
    position.massY + massHeight * 0.5,
    8,
    Math.max(9, width * 0.018),
    palette.terracotta,
    3.4,
  );
  strokePath(ctx, 'rgba(112, 139, 95, 0.5)', 5, () => {
    ctx.moveTo(position.massX + massWidth * 0.34, position.baseY);
    ctx.lineTo(position.massX + massWidth * 0.34, position.massY + massHeight * 0.48);
  });

  ctx.save();
  ctx.shadowColor = 'rgba(78, 53, 31, 0.2)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 7;
  ctx.fillStyle = palette.cream;
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(position.massX - massWidth / 2, position.massY - massHeight / 2, massWidth, massHeight, 15);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.stroke();
  ctx.fillStyle = palette.terracotta;
  ctx.beginPath();
  ctx.arc(position.massX, position.massY, Math.min(9, massHeight * 0.2), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}


export function projectilePosition(
  state: readonly number[],
  width: number,
  height: number,
  gravity = 9.81,
): {
  x: number;
  y: number;
  vacuumX: number;
  vacuumY: number;
  originX: number;
  groundY: number;
  scale: number;
} {
  const scale = Math.max(24, Math.min(width / 11, height / 5.3, 78));
  const originX = width * 0.08;
  const groundY = height * 0.78;
  const clock = state[4] ?? 0;
  const initialY = 0.18;
  const initialVx = state[5] ?? 9;
  const initialVy = state[6] ?? 7.5;
  const vacuumWorldX = initialVx * clock;
  const vacuumWorldY = initialY + initialVy * clock - 0.5 * gravity * clock * clock;
  return {
    x: originX + state[0] * scale,
    y: groundY - state[1] * scale,
    vacuumX: originX + vacuumWorldX * scale,
    vacuumY: groundY - vacuumWorldY * scale,
    originX,
    groundY,
    scale,
  };
}

export function drawProjectileDrag(
  ctx: CanvasRenderingContext2D,
  state: readonly number[],
  width: number,
  height: number,
  options: { trail?: Array<{ x: number; y: number }>; gravity?: number } = {},
): void {
  const gravity = options.gravity ?? 9.81;
  const position = projectilePosition(state, width, height, gravity);
  const clock = state[4] ?? 0;
  const initialVx = state[5] ?? 9;
  const initialVy = state[6] ?? 7.5;
  const radius = Math.max(9, Math.min(width, height) * 0.026);

  strokePath(ctx, 'rgba(45, 41, 36, 0.13)', 2.2, () => {
    ctx.moveTo(width * 0.04, position.groundY);
    ctx.lineTo(width * 0.96, position.groundY);
  });
  ctx.save();
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.09)';
  ctx.lineWidth = 1.2;
  ctx.fillStyle = 'rgba(45, 41, 36, 0.34)';
  ctx.font = '600 9px Inter, system-ui, sans-serif';
  for (let meter = 0; meter <= 10; meter += 1) {
    const x = position.originX + meter * position.scale;
    if (x > width * 0.96) {
      break;
    }
    ctx.beginPath();
    ctx.moveTo(x, position.groundY);
    ctx.lineTo(x, position.groundY + 7);
    ctx.stroke();
    if (meter % 2 === 0) {
      ctx.fillText(`${meter} m`, x - 7, position.groundY + 20);
    }
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = 'rgba(112, 139, 95, 0.28)';
  ctx.lineWidth = 2.2;
  ctx.setLineDash([3, 8]);
  ctx.beginPath();
  let started = false;
  const vacuumLanding = (initialVy + Math.sqrt(initialVy * initialVy + 2 * gravity * 0.18)) / gravity;
  for (let index = 0; index <= 90; index += 1) {
    const t = (vacuumLanding * index) / 90;
    const x = position.originX + initialVx * t * position.scale;
    const y = position.groundY - (0.18 + initialVy * t - 0.5 * gravity * t * t) * position.scale;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(79, 111, 67, 0.52)';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillText('no-drag reference', width * 0.08, height * 0.14);
  ctx.restore();

  if (options.trail) {
    drawTrail(ctx, options.trail, 'rgba(217, 130, 91, ALPHA)', 4.8);
  }

  strokePath(ctx, palette.leafDeep, 4.5, () => {
    ctx.moveTo(position.originX - 8, position.groundY);
    ctx.lineTo(position.originX - 8, position.groundY - 28);
    ctx.lineTo(position.originX + 9, position.groundY - 19);
  });
  circle(ctx, position.originX - 8, position.groundY, 5.5, palette.leaf, 'rgba(45,41,36,0.25)', 1.1);

  const vx = state[2] ?? 0;
  const vy = state[3] ?? 0;
  const speed = Math.hypot(vx, vy);
  if (speed > 0.2) {
    const arrowLength = Math.min(46, 12 + speed * 2.4);
    const ux = -vx / speed;
    const uy = vy / speed;
    const endX = position.x + ux * arrowLength;
    const endY = position.y + uy * arrowLength;
    strokePath(ctx, 'rgba(79, 111, 67, 0.48)', 2.2, () => {
      ctx.moveTo(position.x, position.y);
      ctx.lineTo(endX, endY);
      ctx.moveTo(endX, endY);
      ctx.lineTo(endX - ux * 7 - uy * 4, endY - uy * 7 + ux * 4);
      ctx.moveTo(endX, endY);
      ctx.lineTo(endX - ux * 7 + uy * 4, endY - uy * 7 - ux * 4);
    });
  }

  ctx.save();
  ctx.fillStyle = 'rgba(45, 41, 36, 0.09)';
  ctx.beginPath();
  ctx.ellipse(position.x, position.groundY + 4, radius * 1.1, radius * 0.24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  circle(ctx, position.x, position.y, radius, palette.terracotta);

  if (clock < 0.08) {
    ctx.save();
    ctx.fillStyle = 'rgba(79, 111, 67, 0.58)';
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.fillText('new throw', position.originX - 12, position.groundY - 42);
    ctx.restore();
  }
}

export interface PhaseSample {
  position: number;
  velocity: number;
}

export interface EnergySample {
  t: number;
  value: number;
  kinetic: number;
  potential: number;
}

export function phaseCoordinate(
  mechanism: MechanismId,
  state: readonly number[],
): PhaseSample & { positionLabel: string; velocityLabel: string } {
  if (mechanism === 'pendulum') {
    return { position: state[0], velocity: state[1], positionLabel: 'θ', velocityLabel: 'ω' };
  }
  if (mechanism === 'double-pendulum') {
    return { position: state[0], velocity: state[1], positionLabel: 'θ₁', velocityLabel: 'ω₁' };
  }
  if (mechanism === 'cart-pole') {
    return { position: state[2], velocity: state[3], positionLabel: 'θ', velocityLabel: 'ω' };
  }
  if (mechanism === 'projectile-drag') {
    return { position: state[1], velocity: state[3], positionLabel: 'y', velocityLabel: 'v_y' };
  }
  return { position: state[0], velocity: state[1], positionLabel: 'x', velocityLabel: 'v' };
}

export function drawPhasePortrait(
  ctx: CanvasRenderingContext2D,
  samples: readonly PhaseSample[],
  width: number,
  labels: { positionLabel: string; velocityLabel: string },
  timeSeconds = 0,
  energyTrace: readonly EnergySample[] = [],
): void {
  if (samples.length === 0) {
    return;
  }
  const compact = width < 520;
  const plotWidth = compact ? 116 : 148;
  const plotHeight = compact ? 100 : 116;
  const outerX = width - plotWidth - (compact ? 12 : 18);
  const outerY = compact ? 12 : 18;
  const left = outerX + 15;
  const right = outerX + plotWidth - 10;
  const top = outerY + 17;
  const bottom = outerY + plotHeight - (compact ? 42 : 46);
  const energyLabelY = outerY + plotHeight - 30;
  const energyTop = outerY + plotHeight - 25;
  const energyBottom = outerY + plotHeight - 13;

  const positions = samples.map((sample) => sample.position);
  const velocities = samples.map((sample) => sample.velocity);
  const padRange = (values: number[]): [number, number] => {
    let min = Math.min(...values, 0);
    let max = Math.max(...values, 0);
    if (max - min < 0.08) {
      const center = (max + min) / 2;
      min = center - 0.04;
      max = center + 0.04;
    }
    const padding = (max - min) * 0.12;
    return [min - padding, max + padding];
  };
  const [minPosition, maxPosition] = padRange(positions);
  const [minVelocity, maxVelocity] = padRange(velocities);
  const xFor = (value: number) => left + ((value - minPosition) / (maxPosition - minPosition)) * (right - left);
  const yFor = (value: number) => bottom - ((value - minVelocity) / (maxVelocity - minVelocity)) * (bottom - top);

  ctx.save();
  ctx.fillStyle = 'rgba(255, 248, 237, 0.62)';
  ctx.strokeStyle = 'rgba(45, 41, 36, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(outerX, outerY, plotWidth, plotHeight, 14);
  ctx.fill();
  ctx.stroke();

  if (minPosition < 0 && maxPosition > 0) {
    strokePath(ctx, 'rgba(45, 41, 36, 0.1)', 1, () => {
      const zeroX = xFor(0);
      ctx.moveTo(zeroX, top);
      ctx.lineTo(zeroX, bottom);
    });
  }
  if (minVelocity < 0 && maxVelocity > 0) {
    strokePath(ctx, 'rgba(45, 41, 36, 0.1)', 1, () => {
      const zeroY = yFor(0);
      ctx.moveTo(left, zeroY);
      ctx.lineTo(right, zeroY);
    });
  }

  if (samples.length > 1) {
    strokePath(ctx, 'rgba(112, 139, 95, 0.62)', 1.6, () => {
      samples.forEach((sample, index) => {
        const x = xFor(sample.position);
        const y = yFor(sample.velocity);
        if (index === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
    });
  }
  const current = samples[samples.length - 1];
  circle(ctx, xFor(current.position), yFor(current.velocity), compact ? 3 : 3.6, palette.terracotta);

  if (energyTrace.length > 0) {
    const maxEnergy = Math.max(...energyTrace.map((sample) => sample.value), 1e-9);
    const energyY = (value: number) => energyBottom - (Math.max(0, value) / maxEnergy) * (energyBottom - energyTop);
    strokePath(ctx, 'rgba(45, 41, 36, 0.09)', 1, () => {
      ctx.moveTo(left, energyBottom);
      ctx.lineTo(right, energyBottom);
    });
    if (energyTrace.length > 1) {
      const drawEnergyLine = (valueFor: (sample: EnergySample) => number, color: string, lineWidth: number) => {
        strokePath(ctx, color, lineWidth, () => {
          energyTrace.forEach((sample, index) => {
            const x = left + (index / (energyTrace.length - 1)) * (right - left);
            const y = energyY(valueFor(sample));
            if (index === 0) {
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
          });
        });
      };
      drawEnergyLine((sample) => sample.potential, 'rgba(196, 154, 81, 0.66)', 0.95);
      drawEnergyLine((sample) => sample.kinetic, 'rgba(112, 139, 95, 0.68)', 0.95);
      drawEnergyLine((sample) => sample.value, 'rgba(217, 130, 91, 0.78)', 1.25);
    }
  }

  const currentEnergy = energyTrace[energyTrace.length - 1]?.value;
  const formatEnergy = (value: number) => {
    if (value >= 10) {
      return `${value.toFixed(1)} J`;
    }
    if (value >= 1) {
      return `${value.toFixed(2)} J`;
    }
    return `${value.toFixed(3)} J`;
  };

  ctx.fillStyle = 'rgba(45, 41, 36, 0.46)';
  ctx.font = `${compact ? 8.5 : 9.5}px Inter, system-ui, sans-serif`;
  ctx.fillText('phase', outerX + 10, outerY + 11);
  ctx.textAlign = 'right';
  ctx.fillText(`t ${timeSeconds.toFixed(1)}s`, right, outerY + 11);
  ctx.textAlign = 'left';
  ctx.fillText('energy', left, energyLabelY);
  ctx.fillStyle = 'rgba(112, 139, 95, 0.72)';
  ctx.fillText('T', left + (compact ? 31 : 36), energyLabelY);
  ctx.fillStyle = 'rgba(196, 154, 81, 0.78)';
  ctx.fillText('U', left + (compact ? 41 : 48), energyLabelY);
  ctx.fillStyle = 'rgba(45, 41, 36, 0.46)';
  if (currentEnergy !== undefined && Number.isFinite(currentEnergy)) {
    ctx.textAlign = 'right';
    ctx.fillText(formatEnergy(currentEnergy), right, energyLabelY);
    ctx.textAlign = 'left';
  }
  ctx.fillText('RK4 240 Hz', outerX + 10, outerY + plotHeight - 4);
  ctx.fillText(labels.positionLabel, right - 4, outerY + plotHeight - 4);
  ctx.save();
  ctx.translate(outerX + 8, (top + bottom) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText(labels.velocityLabel, 0, 0);
  ctx.restore();
  ctx.restore();
}

export function drawMechanism(
  ctx: CanvasRenderingContext2D,
  mechanism: MechanismId,
  state: readonly number[],
  width: number,
  height: number,
  trail?: Array<{ x: number; y: number }>,
  params?: { length?: number; driveAmplitude?: number; driveFrequency?: number; gravity?: number },
): void {
  if (mechanism === 'spring-cart') {
    drawSpringCart(ctx, state[0], width, height, { trail });
  } else if (mechanism === 'pendulum') {
    drawPendulum(ctx, state[0], width, height, { trail, lengthMeters: params?.length });
  } else if (mechanism === 'double-pendulum') {
    drawDoublePendulum(ctx, state, width, height, { trail });
  } else if (mechanism === 'cart-pole') {
    drawCartPole(ctx, state, width, height, { trail, poleLength: params?.length });
  } else if (mechanism === 'coupled-oscillators') {
    drawCoupledOscillators(ctx, state, width, height, { trail });
  } else if (mechanism === 'projectile-drag') {
    drawProjectileDrag(ctx, state, width, height, { trail, gravity: params?.gravity });
  } else {
    drawSuspension(ctx, state, width, height, {
      trail,
      driveAmplitude: params?.driveAmplitude,
      driveFrequency: params?.driveFrequency,
    });
  }
}

export function mechanismEndPoint(
  mechanism: MechanismId,
  state: readonly number[],
  width: number,
  height: number,
  params: { length?: number; driveAmplitude?: number; driveFrequency?: number; gravity?: number } = {},
): { x: number; y: number } {
  if (mechanism === 'spring-cart') {
    const position = cartPosition(state[0], width, height);
    return { x: position.x, y: position.y };
  }
  if (mechanism === 'pendulum') {
    const position = pendulumPosition(state[0], width, height, params.length);
    return { x: position.bobX, y: position.bobY };
  }
  if (mechanism === 'double-pendulum') {
    const position = doublePendulumPositions(state, width, height);
    return { x: position.x2, y: position.y2 };
  }
  if (mechanism === 'cart-pole') {
    const position = cartPolePositions(state, width, height, params.length);
    return { x: position.endX, y: position.endY };
  }
  if (mechanism === 'coupled-oscillators') {
    const position = coupledPositions(state, width, height);
    return { x: position.x2, y: position.y - 28 };
  }
  if (mechanism === 'projectile-drag') {
    const position = projectilePosition(state, width, height, params.gravity);
    return { x: position.x, y: position.y };
  }
  const position = suspensionPosition(state, width, height, params.driveAmplitude, params.driveFrequency);
  return { x: position.massX + 34, y: position.massY };
}
