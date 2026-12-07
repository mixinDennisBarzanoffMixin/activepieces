import './veritly-surface.css';

import {
  FlowRetryStrategy,
  FlowOperationType,
  FlowVersionState,
  UpdateRunProgressRequest,
  StepOutputStatus,
  tryParseFriendlyPieceError,
  FlowRun,
  FlowRunStatus,
  WebsocketClientEvent,
  WebsocketServerEvent,
  flowStructureUtil,
  isFailedState,
  isFlowRunStateTerminal,
} from '@activepieces/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  Circle,
  CirclePause,
  CircleX,
  LoaderCircle,
  Play,
  RotateCw,
  X,
} from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import {
  BuilderStateContext,
  useBuilderStateContext,
} from '@/app/builder/builder-hooks';
import { useSocket } from '@/components/providers/socket-provider';
import { flowRunsApi, flowRunUtils } from '@/features/flow-runs';
import { flowsApi } from '@/features/flows';
import { api } from '@/lib/api';

import { VeritlyGraph } from './veritly-graph';
import { VeritlyInspector } from './veritly-inspector';
import { VeritlyQuestion } from './veritly-question';
import { VeritlyRecipe, setup } from './veritly-recipe';
import { ActivepiecesSave } from './veritly-save';
import { VeritlyTools } from './veritly-tools';

function failure(input: { error: unknown; message?: string }) {
  const parsed = tryParseFriendlyPieceError(input.error);
  if (parsed) return parsed.message;
  if (input.message && !input.message.trimStart().startsWith('{'))
    return input.message.split('\n')[0];
  return 'This step could not finish. Check its settings and retry.';
}

function Receipt(props: { output: unknown; project: string }) {
  const agent = z
    .object({
      id: z.string(),
      session: z.string(),
      state: z.string(),
      questions: z.array(z.object({ answer: z.string().nullable() })),
    })
    .safeParse(props.output);
  if (agent.success)
    return (
      <p className="flow-receipt">
        <a
          href={`/${encodeURIComponent(
            props.project,
          )}/session/${encodeURIComponent(agent.data.session)}`}
          target="_blank"
          rel="noreferrer"
        >
          Open AI task
        </a>{' '}
        ·{' '}
        {agent.data.questions.some((question) => question.answer === null) &&
        agent.data.state === 'running'
          ? 'Waiting for an answer'
          : agent.data.state}
      </p>
    );
  const sheet = z
    .object({ id: z.string(), file: z.string() })
    .safeParse(props.output);
  if (sheet.success)
    return (
      <p className="flow-receipt">
        Saved workbook · Receipt {sheet.data.id.slice(0, 8)}
      </p>
    );
  return null;
}

function Questions(props: {
  output: unknown;
  waiting: boolean;
  people: Record<string, string>;
}) {
  const task = z
    .object({
      questions: z.array(
        z.object({
          id: z.string(),
          text: z.string(),
          answer: z.string().nullable(),
          person: z.string().nullable(),
        }),
      ),
    })
    .safeParse(props.output);
  if (!task.success) return null;
  return task.data.questions
    .filter((question) => !props.waiting || question.answer !== null)
    .map((question) => (
      <div key={question.id} className="flow-question">
        <p>{question.text}</p>
        <p>
          {question.answer === null ? 'No answer received.' : question.answer}
        </p>
        {question.person && (
          <p className="flow-meta">
            Answered by {props.people[question.person] || question.person}
          </p>
        )}
      </div>
    ));
}

function label(status: string) {
  return (
    {
      QUEUED: 'Queued',
      RUNNING: 'Running',
      PAUSED: 'Waiting',
      SUCCEEDED: 'Succeeded',
      FAILED: 'Failed',
      CANCELED: 'Cancelled',
      STOPPED: 'Stopped',
      QUOTA_EXCEEDED: 'Credit or quota exhausted',
      INTERNAL_ERROR: 'Failed',
      TIMEOUT: 'Timed out',
      MEMORY_LIMIT_EXCEEDED: 'Memory limit reached',
      LOG_SIZE_EXCEEDED: 'Run log limit reached',
    }[status] || status
  );
}

function Status(props: { status: string }) {
  const Icon =
    props.status === 'SUCCEEDED'
      ? CheckCircle2
      : props.status === 'RUNNING'
      ? LoaderCircle
      : props.status === 'PAUSED'
      ? CirclePause
      : ['FAILED', 'INTERNAL_ERROR', 'TIMEOUT'].includes(props.status)
      ? CircleX
      : Circle;
  return (
    <span className={`flow-status status-${props.status.toLowerCase()}`}>
      <Icon size={16} aria-hidden />
      {label(props.status)}
    </span>
  );
}

function Timeline(props: {
  project: string;
  people: Record<string, string>;
  run: FlowRun;
  active: boolean;
  editable: boolean;
  retry: () => void;
  busy: boolean;
}) {
  const version = useBuilderStateContext((state) => state.flowVersion);
  const bottom = useRef<HTMLDivElement>(null);
  const steps = flowStructureUtil.getAllSteps(version.trigger);
  return (
    <div className="flow-timeline">
      <div className="flow-run-heading">
        <h2>Run detail</h2>
        <Status status={props.run.status} />
      </div>
      <p className="flow-meta">
        {new Date(props.run.startTime || props.run.created).toLocaleString()} ·
        Attempt {props.run.attempt} · Saved version{' '}
        {props.run.flowVersionId.slice(0, 7)} · Run {props.run.id.slice(0, 7)}
      </p>
      <button
        className="flow-jump"
        onClick={() =>
          bottom.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
        }
      >
        Jump to latest
      </button>
      <ol>
        {steps.map((step) => {
          const output = props.run.steps?.[step.name];
          const failed =
            isFailedState(props.run.status) &&
            props.run.failedStep?.name === step.name;
          return (
            <li
              key={step.name}
              data-status={failed ? 'FAILED' : output?.status}
              className={failed ? 'flow-failed' : ''}
            >
              <div className="flow-step-heading">
                <strong>{step.displayName}</strong>
                <Status
                  status={
                    output?.status ||
                    (isFlowRunStateTerminal({
                      status: props.run.status,
                      ignoreInternalError: false,
                    })
                      ? 'Not run'
                      : 'QUEUED')
                  }
                />
                {output?.duration !== undefined && (
                  <span className="flow-meta">
                    {(output.duration / 1000).toFixed(1)} s
                  </span>
                )}
              </div>
              {failed && (
                <div className="flow-failure">
                  <p role="alert">
                    {failure({
                      error: output?.errorMessage,
                      message: props.run.failedStep?.message,
                    })}
                  </p>
                  <button
                    disabled={!props.editable || props.busy}
                    onClick={props.retry}
                  >
                    <RotateCw size={14} />
                    Retry failed step
                  </button>
                </div>
              )}
              <Receipt output={output?.output} project={props.project} />
              <Questions
                output={output?.output}
                waiting={props.run.status === FlowRunStatus.PAUSED}
                people={props.people}
              />
              <VeritlyQuestion
                run={props.run.id}
                step={step.name}
                status={props.run.status}
                editable={props.editable}
                active={props.active}
                busy={props.busy}
              />
              <VeritlyTools
                project={props.project}
                output={output?.output}
                active={props.active}
                running={output?.status === StepOutputStatus.RUNNING}
              />
            </li>
          );
        })}
      </ol>
      <div ref={bottom} />
    </div>
  );
}

export function VeritlySurface(props: {
  active: boolean;
  people: Record<string, string>;
  editable: boolean;
  project: string;
  services: { data: string; office: string };
}) {
  const store = useContext(BuilderStateContext);
  if (!store) throw new Error('Missing flow store');
  const [flow, version, run, selected, clear, remove, setRun] =
    useBuilderStateContext((state) => [
      state.flow,
      state.flowVersion,
      state.run,
      state.selectedStep,
      state.clearRun,
      state.removeStepSelection,
      state.setRun,
    ]);
  const [tab, show] = useState<'builder' | 'runs'>('builder');
  const [error, fail] = useState('');
  const [starting, start] = useState(false);
  const socket = useSocket();
  const meta = z
    .object({
      veritly: z.object({
        creatorUserId: z.string(),
        runnerUserId: z.string().optional(),
        actors: z.record(z.string(), z.string()).optional(),
      }),
    })
    .parse(flow.metadata);
  const person = meta.veritly.runnerUserId || meta.veritly.creatorUserId;
  const runner = props.people[person] || person;
  const list = useQuery({
    enabled: props.active,
    queryKey: ['veritly-runs', flow.id],
    queryFn: () =>
      flowRunsApi.list({
        flowId: [flow.id],
        projectId: flow.projectId,
        rootsOnly: true,
        limit: 50,
      }),
    refetchInterval: props.active && tab === 'runs' ? 3000 : false,
  });
  const root = run ? (run.attempt === 1 ? run.id : run.attemptRoot) : undefined;
  const attempts = useQuery({
    queryKey: ['veritly-attempts', root],
    enabled: props.active && tab === 'runs' && Boolean(root),
    queryFn: () => {
      if (!root) throw new Error('Missing attempt root');
      return flowRunsApi.list({
        flowId: [flow.id],
        projectId: flow.projectId,
        attemptRoot: root,
        limit: 1000,
      });
    },
    refetchInterval: props.active && tab === 'runs' ? 3000 : false,
  });
  const detail = useQuery({
    queryKey: ['veritly-run', run?.id],
    queryFn: () => {
      if (!run) throw new Error('Choose a run');
      return flowRunsApi.getPopulated(run.id);
    },
    enabled: props.active && tab === 'runs' && Boolean(run),
    refetchInterval: (query) =>
      query.state.data &&
      isFlowRunStateTerminal({
        status: query.state.data.status,
        ignoreInternalError: false,
      })
        ? false
        : 1000,
  });
  useEffect(() => {
    const current = store.getState().run;
    if (
      detail.data &&
      detail.data.id === current?.id &&
      detail.data.flowVersionId === version.id
    )
      setRun(
        { ...detail.data, steps: { ...current.steps, ...detail.data.steps } },
        version,
      );
  }, [detail.data, setRun, store, version]);
  useEffect(() => {
    if (!props.active || tab !== 'runs') return;
    const progress = (response: UpdateRunProgressRequest) => {
      const current = store.getState();
      if (!current.run || current.run.id !== response.flowRun.id) return;
      const steps = response.step
        ? flowRunUtils.updateRunSteps(
            current.run.steps,
            response.step.name,
            response.step.path,
            response.step.output,
          )
        : current.run.steps;
      setRun(
        { ...current.run, ...response.flowRun, steps },
        current.flowVersion,
      );
    };
    socket.on(WebsocketClientEvent.UPDATE_RUN_PROGRESS, progress);
    return () => {
      socket.off(WebsocketClientEvent.UPDATE_RUN_PROGRESS, progress);
    };
  }, [socket, store, setRun, tab, props.active]);
  useEffect(() => {
    const begun = (item: FlowRun) => {
      if (item.flowId !== flow.id || !starting) return;
      setRun(item, store.getState().flowVersion);
      start(false);
      show('runs');
    };
    socket.on(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, begun);
    return () => {
      socket.off(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, begun);
    };
  }, [flow.id, socket, starting, store, setRun]);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => {
      start(false);
      fail('The run did not start. Reconnect and try again.');
    }, 5000);
    return () => clearTimeout(timer);
  }, [starting]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') remove();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [remove]);
  const action = useMutation({
    mutationFn: async (kind: 'save' | 'run' | 'retry' | 'cancel') => {
      fail('');
      if (!props.editable)
        throw new Error('You need edit access to change or run this flow.');
      if (kind === 'cancel') {
        if (!run) throw new Error('Choose a run');
        await flowRunsApi.bulkCancel({
          projectId: flow.projectId,
          flowRunIds: [run.id],
        });
        await detail.refetch();
        return;
      }
      if (kind === 'retry') {
        if (!run) throw new Error('Choose a run');
        const item = await flowRunsApi.retry(run.id, {
          projectId: flow.projectId,
          strategy: FlowRetryStrategy.FROM_FAILED_STEP,
        });
        setRun(
          {
            ...item,
            failedStep: undefined,
            steps: Object.fromEntries(
              Object.entries(run.steps).filter(
                ([, output]) => output.status === StepOutputStatus.SUCCEEDED,
              ),
            ),
          },
          version,
        );
        await detail.refetch();
        return;
      }
      await new ActivepiecesSave(store).flush();
      const current = await flowsApi.get(flow.id);
      if (kind === 'save') {
        const saved = await flowsApi.update(flow.id, {
          type: FlowOperationType.LOCK_FLOW,
          request: {},
        });
        store.getState().setFlow(saved);
        store.getState().setVersion(saved.version, false);
        store.getState().setReadOnly(!props.editable);
        return;
      }
      if (!current.version.valid)
        throw new Error(
          'Complete the highlighted step settings before running.',
        );
      if (
        setup({ metadata: current.metadata, version: current.version })?.length
      )
        throw new Error(
          'Complete the required recipe settings before running.',
        );
      if (
        setup({ metadata: current.metadata, version: current.version }) &&
        current.version.state !== FlowVersionState.LOCKED
      )
        throw new Error('Save this recipe before running it.');
      const saved =
        current.version.state === FlowVersionState.LOCKED
          ? current
          : await flowsApi.update(flow.id, {
              type: FlowOperationType.LOCK_FLOW,
              request: {},
            });
      store.getState().setFlow(saved);
      clear(props.editable);
      store.getState().setVersion(saved.version, false);
      start(true);
      socket.emit(WebsocketServerEvent.TEST_FLOW_RUN, {
        flowVersionId: saved.version.id,
      });
    },
    onError: (err) => {
      const body = api.isError(err)
        ? z
            .object({ params: z.object({ message: z.string() }) })
            .safeParse(err.response?.data)
        : undefined;
      fail(
        body?.success
          ? body.data.params.message
          : err instanceof Error
          ? err.message
          : 'This action could not finish.',
      );
    },
  });
  const view = useMutation({
    mutationFn: async (id: string) => {
      const item = await flowRunsApi.getPopulated(id);
      const saved = await flowsApi.get(flow.id, {
        versionId: item.flowVersionId,
      });
      setRun(item, saved.version);
    },
    onError: () => fail('Could not open this run. Try again.'),
  });
  const edit = async () => {
    const current = await flowsApi.get(flow.id);
    store.getState().setVersion(current.version, false);
    clear(props.editable);
    show('builder');
  };
  const step = selected
    ? flowStructureUtil.getStep(selected, version.trigger)
    : undefined;
  return (
    <div className="flow-surface">
      <header className="flow-toolbar">
        <h1 title={version.displayName}>{version.displayName}</h1>
        <span className="flow-meta" title={`Runs as ${runner}`}>
          Runs as {runner}
        </span>
        <div className="flow-actions">
          {tab === 'builder' && (
            <button
              disabled={!props.editable || action.isPending}
              onClick={() => action.mutate('save')}
            >
              Save
            </button>
          )}
          <button
            className="flow-primary"
            disabled={
              !props.editable ||
              action.isPending ||
              starting ||
              Boolean(setup({ metadata: flow.metadata, version })?.length) ||
              (Boolean(setup({ metadata: flow.metadata, version })) &&
                version.state !== FlowVersionState.LOCKED)
            }
            onClick={() => action.mutate('run')}
          >
            <Play size={14} />
            {tab === 'runs' ? 'Run again' : 'Run flow'}
          </button>
        </div>
      </header>
      <nav className="flow-tabs" aria-label="Flow views">
        <button
          aria-current={tab === 'builder' ? 'page' : undefined}
          onClick={() =>
            void edit().catch(() => fail('Could not open the builder.'))
          }
        >
          Builder
        </button>
        <button
          aria-current={tab === 'runs' ? 'page' : undefined}
          onClick={() => show('runs')}
        >
          Runs
        </button>
      </nav>
      {!props.editable && (
        <p className="flow-notice">
          Viewing only. Workspace editors can edit and save. The saved runner
          can schedule, run, retry, cancel and answer.
        </p>
      )}
      {error && (
        <p role="alert" className="flow-error">
          {error}
        </p>
      )}
      {tab === 'builder' && <VeritlyRecipe />}
      {tab === 'builder' ? (
        <div className="flow-workspace">
          <VeritlyGraph />
          {step && (
            <VeritlyInspector
              step={step}
              editable={props.editable && !run}
              close={remove}
              project={props.project}
              services={props.services}
            />
          )}
        </div>
      ) : (
        <div className="flow-runs">
          <aside className="flow-run-list">
            <h2>Runs</h2>
            {list.data?.data.map((item) => (
              <button
                key={item.id}
                aria-current={root === item.id ? 'true' : undefined}
                onClick={() => view.mutate(item.id)}
              >
                {new Date(item.created).toLocaleString()}
                <Status status={item.status} />
              </button>
            ))}
            {list.isError && (
              <p role="alert">
                Could not load runs.{' '}
                <button onClick={() => void list.refetch()}>Try again</button>
              </p>
            )}
          </aside>
          <main className="flow-run-main">
            <div className="flow-run-controls">
              <label>
                Run
                <select
                  aria-label="Run"
                  value={root || ''}
                  onChange={(event) => view.mutate(event.target.value)}
                >
                  <option value="" disabled>
                    Choose a run
                  </option>
                  {list.data?.data.map((item) => (
                    <option key={item.id} value={item.id}>
                      {new Date(item.created).toLocaleString()} ·{' '}
                      {label(item.status)}
                    </option>
                  ))}
                </select>
              </label>
              {run && (
                <label>
                  Attempt
                  <select
                    aria-label="Attempt"
                    value={run.id}
                    disabled={view.isPending}
                    onChange={(event) => view.mutate(event.target.value)}
                  >
                    {[...(attempts.data?.data || [run])]
                      .sort((a, b) => a.attempt - b.attempt)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          Attempt {item.attempt} · {label(item.status)}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <span>Runs as {runner}</span>
              {run &&
                !isFlowRunStateTerminal({
                  status: run.status,
                  ignoreInternalError: false,
                }) && (
                  <button
                    disabled={!props.editable || action.isPending}
                    onClick={() => action.mutate('cancel')}
                  >
                    <X size={14} />
                    Cancel run
                  </button>
                )}
            </div>
            {detail.isError && (
              <p role="status" className="flow-notice">
                Reconnecting…{' '}
                <button onClick={() => void detail.refetch()}>Try again</button>
              </p>
            )}
            {run ? (
              <Timeline
                project={props.project}
                people={props.people}
                run={run}
                active={props.active}
                editable={props.editable}
                retry={() => action.mutate('retry')}
                busy={action.isPending}
              />
            ) : (
              <p className="flow-empty">
                {list.isLoading
                  ? 'Loading runs…'
                  : list.data?.data.length
                  ? 'Choose a run to see its steps.'
                  : 'No runs yet'}
              </p>
            )}
          </main>
        </div>
      )}
    </div>
  );
}
