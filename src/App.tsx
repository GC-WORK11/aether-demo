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
          The physics heart of <a href="https://github.com/GC-WORK11/aether">AETHER</a>, run
          entirely in this page. No video pipeline, no server, no hidden oracle.
        </p>
        <p className="colophon-meta">
          made by govinda ·{' '}
          <a href="https://github.com/GC-WORK11/aether-demo">the source of this page</a>
        </p>
      </footer>
    </main>
  );
}
