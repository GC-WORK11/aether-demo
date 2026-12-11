import { DropAct } from './components/DropAct';
import { ExtractionAct } from './components/ExtractionAct';
import { PlaygroundAct } from './components/PlaygroundAct';
import { StudioAct } from './components/StudioAct';

export default function App() {
  return (
    <main>
      <DropAct />
      <ExtractionAct />
      <PlaygroundAct />
      <StudioAct />
      <footer className="colophon">
        <p>
          Interactive physics demo for <a href="https://github.com/GC-WORK11/aether">AETHER</a> —
          simulations, parameter fitting, and video tracking all run locally in your browser with no
          server or uploads.
        </p>
        <p className="colophon-meta">
          made by govinda ·{' '}
          <a href="https://github.com/GC-WORK11/aether-demo">source code</a>
        </p>
      </footer>
    </main>
  );
}
