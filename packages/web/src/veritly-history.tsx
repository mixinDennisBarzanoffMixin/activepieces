import {
  FlowActionType,
  FlowTriggerType,
  flowPieceUtil,
  FlowVersion,
  PopulatedFlow,
  Step,
} from '@activepieces/shared';
import { useQuery } from '@tanstack/react-query';
import { ReactFlowProvider, useReactFlow, useStore } from '@xyflow/react';
import { ArrowLeft, Fullscreen, Minus, Plus } from 'lucide-react';
import { useContext, useEffect, useMemo, useState } from 'react';

import { FlowCanvas } from '@/app/builder/flow-canvas';
import {
  StepChangeContext,
  StepChangeKind,
  stepChangeStyle,
} from '@/app/builder/flow-canvas/step-change';
import { flowCanvasConsts } from '@/app/builder/flow-canvas/utils/consts';
import { BuilderStateProvider } from '@/app/builder/state/builder-state-provider';
import { CursorPositionProvider } from '@/app/builder/state/cursor-position-context';
import { LoadingSpinner } from '@/components/custom/spinner';
import { Button } from '@/components/ui/button';
import { flowRunUtils } from '@/features/flow-runs';
import { piecesHooks } from '@/features/pieces';
import { api, setVeritlyProjectId } from '@/lib/api';
import { cn } from '@/lib/utils';

import { compare, fields, StepChange } from './veritly-history-diff';

export function VeritlyHistory(props: Props) {
  const read = async (version: string) => {
    setVeritlyProjectId(props.projectId);
    return api.get<PopulatedFlow>(
      `/v1/veritly/automations/${props.flowId}/history/${version}`
    );
  };
  const saved = useQuery({
    queryKey: [
      'veritly-history',
      props.flowId,
      props.history.version,
      props.history.previous?.version,
    ],
    queryFn: async () => ({
      after: await read(props.history.version),
      before: props.history.previous
        ? await read(props.history.previous.version)
        : undefined,
    }),
    retry: false,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (saved.error) props.failed(saved.error);
    if (saved.data) props.loaded();
  }, [saved.data, saved.error]);

  if (saved.isError)
    return (
      <p className="p-4 text-sm text-muted-foreground" role="alert">
        This saved flow version is unavailable.
      </p>
    );
  if (!saved.data)
    return (
      <div className="flex h-full w-full items-center justify-center">
        <LoadingSpinner isLarge={true} />
      </div>
    );
  return (
    <Comparison
      history={props.history}
      after={saved.data.after}
      before={saved.data.before}
    />
  );
}

function Comparison(props: {
  history: VeritlyHistoryVersions;
  after: PopulatedFlow;
  before?: PopulatedFlow;
}) {
  const result = useMemo(
    () =>
      props.before
        ? compare(props.before.version, props.after.version)
        : { changes: [], before: new Map(), after: new Map() },
    [props.before, props.after]
  );
  const [view, setView] = useState<View>(() =>
    !props.before ? 'after' : window.innerWidth >= 700 ? 'both' : 'after'
  );
  const [open, setOpen] = useState<Open | null>(null);
  const change = result.changes.find(
    (item) => item.id === open?.id && item.kind === open.kind
  );
  const pick = (next: Open | null) => {
    setOpen(next);
    if (!next || view === 'both') return;
    if (next.kind === 'Removed') setView('before');
    if (next.kind === 'Added') setView('after');
  };
  const click = ({ side, id }: { side: Side; id: string }) => {
    const kind = result[side].get(id);
    pick(kind ? { id, kind } : null);
  };
  const renamed =
    props.before &&
    props.before.version.displayName !== props.after.version.displayName;
  const previous = props.history.previous;
  const sides: { side: Side; flow: PopulatedFlow; number: number }[] = [
    ...(props.before && previous
      ? [
          {
            side: 'before' as const,
            flow: props.before,
            number: previous.number,
          },
        ]
      : []),
    {
      side: 'after' as const,
      flow: props.after,
      number: props.history.number,
    },
  ];

  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2 text-xs">
        {previous && (
          <div
            className="flex gap-1 rounded-lg border border-border p-0.5"
            role="group"
            aria-label="Compared versions"
          >
            {(
              [
                ['before', `Before · v${previous.number}`],
                ['after', `After · v${props.history.number}`],
                ['both', 'Side by side'],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={view === key ? 'default' : 'ghost'}
                aria-pressed={view === key}
                onClick={() => setView(key)}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        <div className="grow" />
        {previous &&
          (['Added', 'Removed', 'Edited'] as const).map((kind) => (
            <Badge key={kind} kind={kind} />
          ))}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 divide-x divide-border">
          {sides
            .filter((item) => view === 'both' || view === item.side)
            .map((item) => (
              <Canvas
                key={`${view}:${item.side}`}
                flow={item.flow}
                title={`Version ${item.number}`}
                marks={result[item.side]}
                selected={open?.id ?? null}
                onStep={(id) => click({ side: item.side, id })}
              />
            ))}
        </div>
        <aside className="w-60 shrink-0 overflow-y-auto border-l border-border p-3 text-sm max-[600px]:w-44">
          {change && props.before ? (
            <Details
              change={change}
              before={props.before.version}
              after={props.after.version}
              back={() => setOpen(null)}
            />
          ) : (
            <div className="flex flex-col gap-2">
              <h2 className="font-semibold">What changed</h2>
              {!props.before && (
                <p className="text-muted-foreground">First saved version.</p>
              )}
              {renamed && (
                <p>
                  Renamed flow {props.before?.version.displayName} to{' '}
                  {props.after.version.displayName}
                </p>
              )}
              {props.before && !renamed && !result.changes.length && (
                <p className="text-muted-foreground">No flow changes.</p>
              )}
              {result.changes.map((item) => (
                <button
                  key={`${item.kind}:${item.id}`}
                  type="button"
                  className="flex items-center gap-2 rounded-md border border-border p-2 text-left hover:border-ring"
                  onClick={() => pick({ id: item.id, kind: item.kind })}
                >
                  <span className="min-w-0 flex-1 break-words">
                    {(item.after ?? item.before)?.displayName}
                  </span>
                  <Badge kind={item.kind} />
                </button>
              ))}
              {!!result.changes.length && (
                <p className="text-xs text-muted-foreground">
                  Select a step to see what changed in it.
                </p>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Canvas(props: {
  flow: PopulatedFlow;
  title: string;
  marks: Map<string, StepChangeKind>;
  selected: string | null;
  onStep: (id: string) => void;
}) {
  return (
    <section
      className="relative flex min-w-0 flex-1 flex-col"
      aria-label={props.title}
    >
      <h3 className="border-b border-border px-3 py-1 text-xs text-muted-foreground">
        {props.title} · Read only
      </h3>
      <div
        className="relative min-h-0 flex-1"
        onClickCapture={(event) => {
          if (!(event.target instanceof Element)) return;
          const id = event.target
            .closest(`[data-${flowCanvasConsts.STEP_CONTEXT_MENU_ATTRIBUTE}]`)
            ?.getAttribute(
              `data-${flowCanvasConsts.STEP_CONTEXT_MENU_ATTRIBUTE}`
            );
          if (id) props.onStep(id);
        }}
      >
        <ReactFlowProvider>
          <BuilderStateProvider
            flow={props.flow}
            flowVersion={props.flow.version}
            readonly={true}
            hideTestWidget={true}
            run={null}
            outputSampleData={{}}
            inputSampleData={{}}
          >
            <StepChangeContext.Provider
              value={{ marks: props.marks, selected: props.selected }}
            >
              <CursorPositionProvider>
                <Graph />
              </CursorPositionProvider>
            </StepChangeContext.Provider>
          </BuilderStateProvider>
        </ReactFlowProvider>
      </div>
    </section>
  );
}

/** Whole flow in view on open; the opened step is brought to the middle. */
function Graph() {
  const [ready, setReady] = useState(false);
  const selected = useContext(StepChangeContext)?.selected;
  const measured = useStore(
    (state) =>
      state.width > 0 &&
      state.nodeLookup.size > 0 &&
      [...state.nodeLookup.values()].every((node) => !!node.measured.width)
  );
  const { fitView, zoomIn, zoomOut, getNode, setCenter, getZoom } =
    useReactFlow();
  const fit = () => fitView({ padding: 0.12, minZoom: 0.2, maxZoom: 1 });

  useEffect(() => {
    if (!ready || !measured) return;
    const frame = requestAnimationFrame(() => void fit());
    return () => cancelAnimationFrame(frame);
  }, [ready, measured]);

  useEffect(() => {
    const node = selected ? getNode(selected) : undefined;
    if (!node) return;
    void setCenter(
      node.position.x + flowCanvasConsts.AP_NODE_SIZE.STEP.width / 2,
      node.position.y + flowCanvasConsts.AP_NODE_SIZE.STEP.height / 2,
      { zoom: Math.max(getZoom(), 0.55), duration: 300 }
    );
  }, [selected]);

  return (
    <>
      <FlowCanvas setHasCanvasBeenInitialised={setReady} minZoom={0.2} />
      <div className="absolute bottom-2 right-2 z-50 flex gap-1 rounded-lg border border-sidebar-border bg-background p-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Zoom in"
          onClick={() => void zoomIn()}
        >
          <Plus className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Zoom out"
          onClick={() => void zoomOut()}
        >
          <Minus className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Fit to view"
          onClick={() => void fit()}
        >
          <Fullscreen className="size-4" />
        </Button>
      </div>
    </>
  );
}

function Details(props: {
  change: StepChange;
  before: FlowVersion;
  after: FlowVersion;
  back: () => void;
}) {
  const before = usePiece(props.change.before);
  const after = usePiece(props.change.after);
  const rows = fields(
    props.change.before,
    props.change.after,
    props.before,
    props.after,
    { before, after }
  );
  return (
    <div className="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onClick={props.back}
      >
        <ArrowLeft className="size-4" />
        All changes
      </Button>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 break-words font-semibold">
          {(props.change.after ?? props.change.before)?.displayName}
        </h2>
        <Badge kind={props.change.kind} />
      </div>
      {!rows.length && (
        <p className="text-muted-foreground">
          Moved to a different place in the flow.
        </p>
      )}
      <dl className="flex flex-col gap-3">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-col gap-1">
            <dt className="text-xs font-medium text-muted-foreground">
              {row.label}
            </dt>
            {row.before !== undefined && (
              <Value text={row.before} variant="error" label="Before" />
            )}
            {row.after !== undefined && (
              <Value text={row.after} variant="success" label="After" />
            )}
          </div>
        ))}
      </dl>
    </div>
  );
}

function Value(props: {
  text: string;
  label: string;
  variant: 'success' | 'error';
}) {
  return (
    <dd
      className={cn(
        flowRunUtils.getStatusContainerClassName(props.variant),
        'whitespace-pre-wrap break-words px-2 py-1'
      )}
    >
      <span className="sr-only">{props.label}: </span>
      {props.text}
    </dd>
  );
}

function Badge({ kind }: { kind: StepChangeKind }) {
  return (
    <span
      className={cn(
        flowRunUtils.getStatusContainerClassName(stepChangeStyle[kind].variant),
        'flex shrink-0 gap-1 px-2 py-0.5'
      )}
    >
      <span aria-hidden="true">{stepChangeStyle[kind].mark}</span>
      {kind}
    </span>
  );
}

/** Piece metadata turns setting keys into the labels the builder shows. */
function usePiece(step: Step | undefined) {
  const piece =
    step?.type === FlowActionType.PIECE || step?.type === FlowTriggerType.PIECE
      ? step.settings
      : undefined;
  return piecesHooks.usePiece({
    name: piece?.pieceName ?? '',
    version: piece
      ? flowPieceUtil.getExactVersion(piece.pieceVersion)
      : undefined,
    enabled: !!piece,
  }).pieceModel;
}

export type VeritlyHistoryVersions = {
  version: string;
  number: number;
  previous?: { version: string; number: number };
};

type Props = {
  flowId: string;
  projectId: string;
  history: VeritlyHistoryVersions;
  loaded: () => void;
  failed: (error: Error) => void;
};
type Side = 'before' | 'after';
type View = Side | 'both';
type Open = { id: string; kind: StepChangeKind };
