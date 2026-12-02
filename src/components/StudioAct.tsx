import { useRef, useState } from 'react';
import { trackFramePair, assessTrackQuality, type TrackedSample } from '../studio/tracker';
import { extractFromTrack, type StudioExtraction } from '../studio/extract';

type Phase = 'idle' | 'tracking' | 'done' | 'failed';

const SAMPLE_FPS = 15;
const TRACK_WIDTH = 480;

export function StudioAct() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [extraction, setExtraction] = useState<StudioExtraction | null>(null);
  const [quality, setQuality] = useState<{ quality: number; warnings: string[] } | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  async function handleFile(file: File) {
    if (busyRef.current) return;
    busyRef.current = true;
    setPhase('tracking');
    setProgress(0);
    setExtraction(null);
    setQuality(null);
    const url = URL.createObjectURL(file);
    setVideoUrl(url);
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error('the video could not be read'));
      });
      const scale = TRACK_WIDTH / video.videoWidth;
      const w = TRACK_WIDTH;
      const h = Math.round(video.videoHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const duration = Math.min(video.duration, 20);
      const samples: TrackedSample[] = [];
      let prev: ImageData | null = null;
      const steps = Math.floor(duration * SAMPLE_FPS);
      for (let i = 0; i <= steps; i += 1) {
        const t = (i / SAMPLE_FPS);
        video.currentTime = t;
        await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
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
        setExtraction(result);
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

  return (
    <section className="act studio-act" aria-labelledby="studio-title">
      <div className="studio-copy">
        <p className="eyebrow">the studio</p>
        <h2 id="studio-title">Film a swing. Read its physics.</h2>
        <p className="quiet-line">
          Drop a short clip of something swinging or bouncing. The page tracks the motion
          in your browser — nothing uploads anywhere — and reads the rhythm, the fade,
          and what the rhythm honestly means.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />
        <div
          className="studio-dropzone"
          role="button"
          tabIndex={0}
          aria-label="Choose a video of a swinging object"
          onClick={() => fileRef.current?.click()}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileRef.current?.click(); }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files?.[0];
            if (file) void handleFile(file);
          }}
        >
          {phase === 'tracking' ? `reading the motion — ${progress}%` : 'drop a video here, or click to choose'}
        </div>
        {phase === 'failed' && (
          <p className="studio-note">
            not enough clear motion to read — a still camera, a plain background,
            and a few full swings work best
          </p>
        )}
        {quality && quality.warnings.map((warning) => (
          <p className="studio-note" key={warning}>{warning}</p>
        ))}
        {extraction && (
          <div className="studio-readout">
            <dl>
              <div><dt>swing rhythm</dt><dd>{extraction.frequencyHz.toFixed(2)} Hz — one full swing every {extraction.periodSeconds.toFixed(2)} s</dd></div>
              {extraction.pendulumLengthMeters !== null && (
                <div><dt>pendulum length</dt><dd>{extraction.pendulumLengthMeters.toFixed(2)} m, if it swings as a simple pendulum</dd></div>
              )}
              <div><dt>the fade</dt><dd>{extraction.decayPerSecond > 0.005 ? `${extraction.decayPerSecond.toFixed(3)} per second — the swing shrinks by a third every ${(Math.log(3) / extraction.decayPerSecond).toFixed(1)} s` : 'too small to measure — nearly frictionless, or too short a clip'}</dd></div>
              <div><dt>the evidence</dt><dd>{extraction.sampleCount} tracked positions over {extraction.durationSeconds.toFixed(1)} s</dd></div>
            </dl>
            {extraction.honestNotes.map((note) => (
              <p className="studio-note" key={note}>{note}</p>
            ))}
          </div>
        )}
      </div>
      <div className="studio-stage">
        {videoUrl && phase === 'done' && (
          <video className="studio-video" src={videoUrl} controls muted loop playsInline />
        )}
        {phase === 'idle' && (
          <div className="studio-stage-empty" aria-hidden="true">
            <p>a phone video of anything on a string is perfect — a keyring, a pendulum clock, a swing in a park</p>
          </div>
        )}
      </div>
    </section>
  );
}
