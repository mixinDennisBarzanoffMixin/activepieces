import './veritly-theme.css';

import {
  FlowOperationType,
  FlowVersionState,
  FlowStatus,
  StepOutputStatus,
  isFlowRunStateTerminal,
} from '@activepieces/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { z } from 'zod';

import { BuilderPage } from '@/app/builder';
import {
  BuilderStateContext,
  useBuilderStateContext,
} from '@/app/builder/builder-hooks';
import { BuilderExtensions } from '@/app/builder/extensions';
import { RightSideBarType } from '@/app/builder/types';
import { useSocket } from '@/components/providers/socket-provider';
import { Button } from '@/components/ui/button';
import { flowRunsApi, flowRunUtils } from '@/features/flow-runs';
import { flowsApi } from '@/features/flows';
import { authenticationSession } from '@/lib/authentication-session';

import { VeritlyProperties } from './veritly-properties';
import { VeritlyQuestion } from './veritly-question';
import { VeritlyRanAs } from './veritly-ran-as';
import { VeritlyRecipe, setup } from './veritly-recipe';
import { ActivepiecesSave } from './veritly-save';
import { VeritlyTools } from './veritly-tools';

function Actions(props: { people: Record<string, string>; editable: boolean }) {
  const store = useContext(BuilderStateContext);
  if (!store) throw new Error('Missing builder store');
  const socket = useSocket();
  const [flow, run, sidebar] = useBuilderStateContext((state) => [
    state.flow,
    state.run,
    state.setRightSidebar,
  ]);
  const meta = z
    .object({
      veritly: z.object({
        creatorUserId: z.string(),
        runnerUserId: z.string().optional(),
      }),
    })
    .parse(flow.metadata);
  const person = meta.veritly.runnerUserId || meta.veritly.creatorUserId;
  const action = useMutation({
    retry: false,
    mutationFn: async (kind: 'save' | 'run' | 'enable' | 'disable') => {
      if (!props.editable) throw new Error('Viewing only');
      await new ActivepiecesSave(store).flush();
      const current = await flowsApi.get(flow.id);
      if (
        (kind === 'run' || kind === 'enable') &&
        (!current.version.valid ||
          setup({ metadata: current.metadata, version: current.version })
            ?.length)
      )
        throw new Error(
          'Complete the highlighted step settings before running.',
        );
      const saved =
        kind !== 'save' && current.version.state === FlowVersionState.LOCKED
          ? current
          : await flowsApi.update(flow.id, {
              type: FlowOperationType.LOCK_FLOW,
              request: {},
            });
      store.getState().setFlow(saved);
      store.getState().setVersion(saved.version, false);
      store.getState().setReadOnly(false);
      if (kind === 'enable' || kind === 'disable') {
        const updated = await flowsApi.update(
          flow.id,
          kind === 'enable'
            ? { type: FlowOperationType.LOCK_AND_PUBLISH, request: {} }
            : {
                type: FlowOperationType.CHANGE_STATUS,
                request: { status: FlowStatus.DISABLED },
              },
        );
        store.getState().setFlow(updated);
        store.getState().setVersion(updated.version, false);
        store.getState().setReadOnly(false);
        return;
      }
      if (kind === 'save') {
        toast.success('Flow saved');
        return;
      }
      store.getState().clearRun(props.editable);
      const started = await flowRunsApi.test({
        projectId: saved.projectId,
        flowVersionId: saved.version.id,
      });
      flowRunsApi.follow({
        socket,
        initialRun: started,
        onUpdate: (response) => {
          const state = store.getState();
          if (state.run && state.run.id !== started.id) return;
          const steps = state.run?.steps || {};
          state.setRun(
            {
              ...response.flowRun,
              steps: response.step
                ? flowRunUtils.updateRunSteps(
                    steps,
                    response.step.name,
                    response.step.path,
                    response.step.output,
                  )
                : steps,
            },
            saved.version,
          );
        },
      });
    },
    onError: (err) => toast.error(err.message),
  });
  const start = action.mutate;
  useEffect(() => {
    const run = () => {
      if (!window.sessionStorage.getItem('veritly-run')) return;
      window.sessionStorage.removeItem('veritly-run');
      start('run');
    };
    run();
    window.addEventListener('veritly-run', run);
    return () => window.removeEventListener('veritly-run', run);
  }, [start]);
  return (
    <>
      {run ? (
        <VeritlyRanAs people={props.people} />
      ) : (
        <span
          className="text-xs text-muted-foreground"
          title={`Runs as ${props.people[person] || person}`}
        >
          Runs as {props.people[person] || person}
        </span>
      )}
      {!props.editable && (
        <span className="text-xs text-muted-foreground">Viewing only</span>
      )}
      <Button variant="ghost" onClick={() => sidebar(RightSideBarType.RUNS)}>
        Runs
      </Button>
      {!run && (
        <Button
          variant="outline"
          disabled={!props.editable || action.isPending}
          onClick={() => action.mutate('save')}
        >
          Save
        </Button>
      )}
      {!run && (
        <Button
          variant="ghost"
          disabled={!props.editable || action.isPending}
          onClick={() =>
            action.mutate(
              flow.status === FlowStatus.ENABLED ? 'disable' : 'enable',
            )
          }
        >
          {flow.status === FlowStatus.ENABLED
            ? 'Disable trigger'
            : 'Enable trigger'}
        </Button>
      )}
      <Button
        disabled={
          !props.editable ||
          action.isPending ||
          Boolean(
            run &&
              !isFlowRunStateTerminal({
                status: run.status,
                ignoreInternalError: false,
              }),
          )
        }
        onClick={() => action.mutate('run')}
      >
        Run flow
      </Button>
    </>
  );
}

function Question(props: {
  active: boolean;
  editable: boolean;
  project: string;
}) {
  const [run, step, flow] = useBuilderStateContext((state) => [
    state.run,
    state.selectedStep,
    state.flow,
  ]);
  if (!run || !step) return null;
  return (
    <>
      <VeritlyQuestion
        run={run.id}
        step={step}
        status={run.status}
        editable={
          props.editable &&
          flow.ownerId === authenticationSession.getCurrentUserId()
        }
        active={props.active}
        busy={false}
      />
      <VeritlyTools
        project={props.project}
        output={run.steps?.[step]?.output}
        running={run.steps?.[step]?.status === StepOutputStatus.RUNNING}
        active={props.active}
      />
    </>
  );
}

function Run(props: { active: boolean; editable: boolean }) {
  const store = useContext(BuilderStateContext);
  if (!store) throw new Error('Missing builder store');
  const location = useLocation();
  const run = useBuilderStateContext((state) => state.run);
  const id = location.pathname.match(/\/runs\/([^/]+)/)?.[1];
  const previous = useRef(id);
  useEffect(() => {
    const changed = previous.current && !id;
    previous.current = id;
    if (!changed) return;
    void flowsApi
      .get(store.getState().flow.id)
      .then((flow) => {
        store.getState().setFlow(flow);
        store.getState().setVersion(flow.version);
        store.getState().clearRun(props.editable);
      })
      .catch((err: Error) => toast.error(err.message));
  }, [id, props.editable, store]);
  const detail = useQuery({
    queryKey: ['veritly-builder-run', id || run?.id],
    enabled: props.active && Boolean(id || run),
    queryFn: () => {
      const key = id || store.getState().run?.id;
      if (!key) throw new Error('Missing run');
      return flowRunsApi.getPopulated(key);
    },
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
    if (!detail.data) return;
    const item = detail.data;
    void flowsApi
      .get(item.flowId, { versionId: item.flowVersionId })
      .then((flow) => {
        if (item.flowId !== store.getState().flow.id) return;
        if (!id && item.id !== store.getState().run?.id) return;
        store.getState().setRun(item, flow.version);
      })
      .catch((err: Error) => toast.error(err.message));
  }, [detail.data, id, store]);
  return null;
}

function VeritlyBuilder(props: {
  active: boolean;
  people: Record<string, string>;
  editable: boolean;
  project: string;
  services: { data: string; office: string };
}) {
  return (
    <VeritlyProperties.Provider
      value={{ project: props.project, services: props.services }}
    >
      <BuilderExtensions.Provider
        value={{
          actions: <Actions people={props.people} editable={props.editable} />,
          notice: <VeritlyRecipe />,
          output: (
            <Question
              active={props.active}
              editable={props.editable}
              project={props.project}
            />
          ),
          properties: VeritlyProperties.Form,
        }}
      >
        <Run active={props.active} editable={props.editable} />
        <BuilderPage />
      </BuilderExtensions.Provider>
    </VeritlyProperties.Provider>
  );
}

export { VeritlyBuilder };
