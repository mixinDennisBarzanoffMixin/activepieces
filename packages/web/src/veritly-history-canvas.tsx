import { useEffect, useState } from 'react';
import { useReactFlow, useStore } from '@xyflow/react';
import { FlowCanvas } from '@/app/builder/flow-canvas';
import { CursorPositionProvider } from '@/app/builder/state/cursor-position-context';

/** The native builder canvas, under the same read-only BuilderStateProvider. No runner or settings editor. */
export function VeritlyHistoryCanvas(props: {
  changed: { id: string; kind: 'Added' | 'Removed' | 'Edited' }[];
}) {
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
          .map((item) => {
            const color = {
              Added: '#168647',
              Removed: '#c23c54',
              Edited: '#aa740b',
            }[item.kind];
            const node = `.react-flow__node[data-id="${CSS.escape(item.id)}"]`;
            return `${node} { outline: 2px solid ${color}; outline-offset: 4px; border-radius: 12px; }
                ${node}::after { content: "${item.kind}"; position: absolute; right: 0; top: -25px; padding: 3px 6px; border-radius: 4px; background: ${color}; color: white; font-size: 10px; font-weight: 600; pointer-events: none; }`;
          })
          .join('\n')}
      </style>
      <CursorPositionProvider>
        <FlowCanvas setHasCanvasBeenInitialised={set} />
      </CursorPositionProvider>
    </div>
  );
}
