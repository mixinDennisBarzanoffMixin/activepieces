import { useEffect, useState } from 'react';
import { useReactFlow, useStore } from '@xyflow/react';
import { FlowCanvas } from '@/app/builder/flow-canvas';
import { CursorPositionProvider } from '@/app/builder/state/cursor-position-context';

/** The native builder canvas, under the same read-only BuilderStateProvider. No runner or settings editor. */
export function VeritlyHistoryCanvas(props: { changed: string[] }) {
  const [ready, set] = useState(false);
  const initialized = useStore(
    (state) =>
      state.nodeLookup.size > 0 &&
      [...state.nodeLookup.values()].every(
        (node) => !!node.measured.width && !!node.measured.height,
      ),
  );
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (!ready || !initialized) return;
    const frame = requestAnimationFrame(
      () => void fitView({ padding: 0.25, minZoom: 0.2, maxZoom: 1 }),
    );
    return () => cancelAnimationFrame(frame);
  }, [ready, initialized, fitView]);
  return (
    <div className="relative h-full w-full" aria-label="Saved flow canvas">
      <style>
        {props.changed
          .map(
            (id) =>
              `.react-flow__node[data-id="${CSS.escape(id)}"] { outline: 2px solid #6c8cff; outline-offset: 4px; border-radius: 12px; }`,
          )
          .join('\n')}
      </style>
      <CursorPositionProvider>
        <FlowCanvas setHasCanvasBeenInitialised={set} />
      </CursorPositionProvider>
    </div>
  );
}
