import { useEffect, useRef, useState } from 'react';
import { trackFramePair, assessTrackQuality, type TrackedSample } from '../studio/tracker';
import { extractFromTrack, type StudioExtraction } from '../studio/extract';

type Phase = 'idle' | 'tracking' | 'done' | 'failed';
type SourceKind = 'none' | 'video' | 'sample';

const SAMPLE_FPS = 15;
const TRACK_WIDTH = 480;
const SAMPLE_HEIGHT = 360;
const SAMPLE_DURATION_SECONDS = 6;

const SAMPLE_PENDULUM = {
  lengthMeters: 0.55,
  gravity: 9.81,
  decayPerSecond: 0.085,
  initialAngleRad: 0.44,
  initialPhaseRad: 0.35,
};

function drawSampleFrame(ctx: CanvasRenderingContext2D, width: number, height: number, timeSeconds: number): void {
  ctx.fillStyle = '#ede5d8';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = 'rgba(45, 41, 36, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(width * 0.14, height * 0.12);
  ctx.lineTo(width * 0.86, height * 0.12);
  ctx.stroke();

  const omega = Math.sqrt(SAMPLE_PENDULUM.gravity / SAMPLE_PENDULUM.lengthMeters);
  const angle =
    SAMPLE_PENDULUM.initialAngleRad *
    Math.exp(-SAMPLE_PENDULUM.decayPerSecond * timeSeconds) *
    Math.cos(omega * timeSeconds + SAMPLE_PENDULUM.initialPhaseRad);

  const pivotX = width * 0.5;
  const pivotY = height * 0.12;
  const stringLength = height * 0.64;
  const bobX = pivotX + Math.sin(angle) * stringLength;
  const bobY = pivotY + Math.cos(angle) * stringLength;

  ctx.strokeStyle = '#3b352d';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(pivotX, pivotY);
  ctx.lineTo(bobX, bobY);
  ctx.stroke();

  ctx.fillStyle = '#2d2924';
  ctx.beginPath();
  ctx.arc(pivotX, pivotY, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#2f3d32';
  ctx.beginPath();
  ctx.arc(bobX, bobY, 17, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255, 249, 240, 0.35)';
  ctx.beginPath();
  ctx.arc(bobX - 5, bobY - 5, 5, 0, Math.PI * 2);
  ctx.fill();
}

function drawOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSeconds: number,
  extraction: StudioExtraction,
  pivotXTrack: number,
): void {
  ctx.clearRect(0, 0, width, height);
  const { frequencyHz, decayPerSecond, amplitudePixels, phaseRad, vertical } = extraction;
  const scale = width / TRACK_WIDTH;
  const amp = amplitudePixels * Math.exp(-decayPerSecond * timeSeconds) * scale;
  const phaseAngle = 2 * Math.PI * frequencyHz * timeSeconds + phaseRad;
  const pivotX = pivotXTrack * scale;

  if (vertical) {
    const centerY = height * 0.5;
    const bobY = centerY + amp * Math.cos(phaseAngle);
    ctx.strokeStyle = 'rgba(217, 130, 91, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(pivotX, height * 0.12);
    ctx.lineTo(pivotX, bobY);
    ctx.stroke();
    ctx.fillStyle = 'rgba(217, 130, 91, 0.95)';
    ctx.beginPath();
    ctx.arc(pivotX, bobY, 9, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const lengthPx = height * 0.64;
  const pivotY = height * 0.12;
  const dx = amp * Math.cos(phaseAngle);
  const frac = lengthPx > 0 ? Math.min(0.95, Math.abs(dx) / lengthPx) : 0;
  const bobY = pivotY + lengthPx * Math.sqrt(Math.max(0.3, 1 - frac * frac));
  const bobX = pivotX + dx;

  ctx.strokeStyle = 'rgba(217, 130, 91, 0.9)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(pivotX, pivotY);
  ctx.lineTo(bobX, bobY);
  ctx.stroke();
  ctx.fillStyle = 'rgba(217, 130, 91, 0.95)';
  ctx.beginPath();
  ctx.arc(bobX, bobY, 9, 0, Math.PI * 2);
  ctx.fill();
}

async function resolveVideoDuration(video: HTMLVideoElement, fallbackSeconds?: number): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return video.duration;
  }
  await new Promise<void>((resolve) => {
    const finish = () => {
      video.removeEventListener('timeupdate', finish);
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('timeupdate', finish, { once: true });
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = 1e7;
    window.setTimeout(finish, 800);
  });
  if (Number.isFinite(video.duration) && video.duration > 0) {
    video.currentTime = 0;
    return video.duration;
  }
  return fallbackSeconds ?? 8;
}

export function StudioAct() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [sourceKind, setSourceKind] = useState<SourceKind>('none');
  const [progress, setProgress] = useState(0);
  const [extraction, setExtraction] = useState<StudioExtraction | null>(null);
  const [quality, setQuality] = useState<{ quality: number; warnings: string[] } | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement>(null);
  const videoNodeRef = useRef<HTMLVideoElement | null>(null);
  const overlayDataRef = useRef<{ extraction: StudioExtraction; pivotX: number } | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    return () => {
      if (videoUrl) {
        URL.revokeObjectURL(videoUrl);
      }
    };
  }, [videoUrl]);

  function replaceVideoUrl(nextUrl: string | null) {
    setVideoUrl((previous) => {
      if (previous) {
        URL.revokeObjectURL(previous);
      }
      return nextUrl;
    });
  }

  async function recordWebcam() {
    if (busyRef.current || recording) return;
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setCameraError('Webcam recording is not available in this browser — drop a video file or try the sample clip.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      setRecording(true);
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
        void handleFile(new File([blob], 'webcam.webm', { type: blob.type }), 8);
      };
      recorder.start();
      window.setTimeout(() => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, 8000);
    } catch {
      setRecording(false);
      setCameraError('Camera access was blocked or unavailable — drop a video file or try the sample clip.');
    }
  }

  async function runSampleClip() {
    if (busyRef.current || recording) return;
    busyRef.current = true;
    setCameraError(null);
    setPhase('tracking');
    setSourceKind('sample');
    setProgress(0);
    setExtraction(null);
    setQuality(null);
    replaceVideoUrl(null);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = TRACK_WIDTH;
      canvas.height = SAMPLE_HEIGHT;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        setPhase('failed');
        return;
      }

      const samples: TrackedSample[] = [];
      let prev: ImageData | null = null;
      const steps = Math.floor(SAMPLE_DURATION_SECONDS * SAMPLE_FPS);
      for (let i = 0; i <= steps; i += 1) {
        const t = i / SAMPLE_FPS;
        drawSampleFrame(ctx, TRACK_WIDTH, SAMPLE_HEIGHT, t);
        const frame = ctx.getImageData(0, 0, TRACK_WIDTH, SAMPLE_HEIGHT);
        if (prev) {
          const sample = trackFramePair(prev, frame, t);
          if (sample) samples.push(sample);
        }
        prev = frame;
        if (i % 15 === 0) {
          setProgress(Math.round((i / steps) * 100));
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        }
      }

      const q = assessTrackQuality(samples);
      setQuality(q);
      const result = extractFromTrack(samples);
      if (result) {
        const meanX = samples.reduce((acc, sample) => acc + sample.x, 0) / samples.length;
        overlayDataRef.current = { extraction: result, pivotX: meanX };
        setExtraction(result);
        setProgress(100);
        setPhase('done');
      } else {
        setPhase('failed');
      }
    } catch {
      setPhase('failed');
    } finally {
      busyRef.current = false;
    }
  }

  async function handleFile(file: File, fallbackDurationSeconds?: number) {
    if (busyRef.current) return;
    busyRef.current = true;
    setCameraError(null);
    setPhase('tracking');
    setSourceKind('video');
    setProgress(0);
    setExtraction(null);
    setQuality(null);
    const url = URL.createObjectURL(file);
    replaceVideoUrl(url);
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error('the video could not be read'));
      });
      if (!video.videoWidth || !video.videoHeight) {
        throw new Error('the video had no readable frames');
      }
      const scale = TRACK_WIDTH / video.videoWidth;
      const w = TRACK_WIDTH;
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        throw new Error('canvas context unavailable');
      }
      const rawDuration = await resolveVideoDuration(video, fallbackDurationSeconds);
      const duration = Math.min(rawDuration, 20);
      const steps = Math.floor(duration * SAMPLE_FPS);
      if (steps < 2) {
        throw new Error('clip is too short to track');
      }
      const samples: TrackedSample[] = [];
      let prev: ImageData | null = null;
      for (let i = 0; i <= steps; i += 1) {
        const t = i / SAMPLE_FPS;
        video.currentTime = Math.min(t, Math.max(0, duration - 0.01));
        await new Promise<void>((resolve) => {
          const onSeeked = () => resolve();
          video.addEventListener('seeked', onSeeked, { once: true });
          window.setTimeout(onSeeked, 400);
        });
        ctx.drawImage(video, 0, 0, w, h);
        const frame = ctx.getImageData(0, 0, w, h);
        if (prev) {
          const sample = trackFramePair(prev, frame, t);
          if (sample) samples.push(sample);
        }
        prev = frame;
        if (i % 15 === 0) setProgress(Math.round((i / steps) * 100));
      }
      const q = assessTrackQuality(samples);
      setQuality(q);
      const result = extractFromTrack(samples);
      if (result) {
        const meanX = samples.reduce((acc, sample) => acc + sample.x, 0) / samples.length;
        overlayDataRef.current = { extraction: result, pivotX: meanX };
        setExtraction(result);
        setProgress(100);
        setPhase('done');
      } else {
        setPhase('failed');
      }
    } catch {
      setPhase('failed');
    } finally {
      busyRef.current = false;
    }
  }

  useEffect(() => {
    if (phase !== 'done' || !extraction) {
      return undefined;
    }
    let raf = 0;
    const startTime = performance.now();

    const draw = (now: number) => {
      const data = overlayDataRef.current;
      if (!data) {
        return;
      }

      if (sourceKind === 'sample') {
        const sampleCanvas = sampleCanvasRef.current;
        const overlayCanvas = overlayRef.current;
        if (sampleCanvas && overlayCanvas) {
          const rect = sampleCanvas.getBoundingClientRect();
          const w = Math.max(1, Math.round(rect.width));
          const h = Math.max(1, Math.round(rect.height));
          if (sampleCanvas.width !== w || sampleCanvas.height !== h) {
            sampleCanvas.width = w;
            sampleCanvas.height = h;
          }
          if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
            overlayCanvas.width = w;
            overlayCanvas.height = h;
          }
          const sampleCtx = sampleCanvas.getContext('2d');
          const overlayCtx = overlayCanvas.getContext('2d');
          const t = ((now - startTime) / 1000) % SAMPLE_DURATION_SECONDS;
          if (sampleCtx) {
            drawSampleFrame(sampleCtx, w, h, t);
          }
          if (overlayCtx) {
            drawOverlay(overlayCtx, w, h, t, data.extraction, data.pivotX);
          }
        }
      } else if (sourceKind === 'video') {
        const canvas = overlayRef.current;
        const video = videoNodeRef.current;
        if (canvas && video) {
          const rect = video.getBoundingClientRect();
          if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
            canvas.width = Math.round(rect.width);
            canvas.height = Math.round(rect.height);
          }
          const ctx = canvas.getContext('2d');
          if (ctx && rect.width > 0) {
            drawOverlay(ctx, canvas.width, canvas.height, video.currentTime, data.extraction, data.pivotX);
          }
        }
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [phase, extraction, sourceKind]);

  const busy = phase === 'tracking' || recording;

  return (
    <section className="act studio-act" id="studio" aria-labelledby="studio-title">
      <div className="act-heading studio-heading">
        <span className="act-numeral" aria-hidden="true">iv</span>
        <div>
          <p className="eyebrow">the studio</p>
          <h2 id="studio-title">Film a swing. Read its physics.</h2>
          <p className="quiet-line">
            Drop a short video of something swinging or bouncing. Everything runs locally in your
            browser — nothing is uploaded — and the page reads its frequency, decay, and pendulum
            length directly from the pixels.
          </p>
        </div>
      </div>

      <div className="studio-layout">
        <div className="studio-copy">
          <input
            ref={fileRef}
            type="file"
            accept="video/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleFile(file);
            }}
          />
          <div
            className="studio-dropzone"
            role="button"
            tabIndex={0}
            aria-disabled={busy}
            aria-label="Choose a video of a swinging object"
            onClick={() => {
              if (!busy) fileRef.current?.click();
            }}
            onKeyDown={(event) => {
              if (!busy && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                fileRef.current?.click();
              }
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (busy) return;
              const file = event.dataTransfer.files?.[0];
              if (file) void handleFile(file);
            }}
          >
            {phase === 'tracking'
              ? `tracking frames — ${progress}%`
              : recording
                ? 'filming — keep the camera still, 8 seconds'
                : 'drop a video here, or click to choose'}
          </div>
          {!busy && (
            <div className="studio-actions">
              <button
                type="button"
                className="studio-record"
                data-testid="studio-sample-button"
                onClick={() => void runSampleClip()}
              >
                try a sample clip
              </button>
              <button type="button" className="studio-record" onClick={() => void recordWebcam()}>
                or film 8 seconds with webcam
              </button>
            </div>
          )}
          {cameraError && <p className="studio-note">{cameraError}</p>}
          {phase === 'failed' && (
            <p className="studio-note">
              not enough clear motion to read — a still camera, a plain background,
              and a few full swings work best
            </p>
          )}
          {quality &&
            quality.warnings.map((warning) => (
              <p className="studio-note" key={warning}>
                {warning}
              </p>
            ))}
          {extraction && (
            <div className="studio-readout" data-testid="studio-readout">
              <dl>
                <div>
                  <dt>swing frequency</dt>
                  <dd>
                    {extraction.frequencyHz.toFixed(2)} Hz — one full swing every{' '}
                    {extraction.periodSeconds.toFixed(2)} s
                  </dd>
                </div>
                {extraction.pendulumLengthMeters !== null && (
                  <div>
                    <dt>pendulum length</dt>
                    <dd>
                      {extraction.pendulumLengthMeters.toFixed(2)} m (for a simple pendulum)
                    </dd>
                  </div>
                )}
                <div>
                  <dt>decay rate</dt>
                  <dd>
                    {extraction.decayPerSecond > 0.005
                      ? `${extraction.decayPerSecond.toFixed(3)} /s — amplitude drops to a third every ${(Math.log(3) / extraction.decayPerSecond).toFixed(1)} s`
                      : 'too small to measure — nearly frictionless, or clip is short'}
                  </dd>
                </div>
                <div>
                  <dt>tracked frames</dt>
                  <dd>
                    {extraction.sampleCount} positions over {extraction.durationSeconds.toFixed(1)} s
                  </dd>
                </div>
              </dl>
              {extraction.honestNotes.map((note) => (
                <p className="studio-note" key={note}>
                  {note}
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="studio-stage">
          {sourceKind === 'video' && videoUrl && phase === 'done' && extraction && (
            <div className="studio-player">
              <video
                className="studio-video"
                src={videoUrl}
                controls
                muted
                loop
                playsInline
                ref={(node) => {
                  videoNodeRef.current = node;
                }}
              />
              <canvas className="studio-overlay" ref={overlayRef} aria-hidden="true" />
            </div>
          )}
          {sourceKind === 'sample' && phase === 'done' && extraction && (
            <div className="studio-player studio-sample-player">
              <canvas
                className="studio-sample-canvas"
                ref={sampleCanvasRef}
                aria-label="Sample swinging pendulum clip with reconstructed physics overlay"
              />
              <canvas className="studio-overlay" ref={overlayRef} aria-hidden="true" />
              <span className="studio-legend">dark: clip pixels · terracotta: fitted pendulum</span>
            </div>
          )}
          {phase !== 'done' && (
            <div className="studio-stage-empty" aria-hidden="true">
              <p>
                a phone video of anything on a string works well — a keyring, a pendulum clock, or a
                park swing. Or click &ldquo;try a sample clip&rdquo; to see the tracker run live.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
