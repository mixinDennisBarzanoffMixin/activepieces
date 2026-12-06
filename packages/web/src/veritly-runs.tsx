import {
  FlowRetryStrategy,
  isFailedState,
  isFlowRunStateTerminal,
} from '@activepieces/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { Button } from '@/components/ui/button';
import { flowRunsApi } from '@/features/flow-runs';
import { flowsApi } from '@/features/flows';

import { VeritlyHook } from './veritly-hook';

function useWatch(selected: string | undefined) {
  const [version, setRun] = useBuilderStateContext((state) => [
    state.flowVersion,
    state.setRun,
  ]);
  const detail = useQuery({
    queryKey: ['veritly-run', selected],
    queryFn: () => {
      if (!selected) throw new Error('Choose a run');
      return flowRunsApi.getPopulated(selected);
    },
    enabled: Boolean(selected),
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
    if (
      detail.data &&
      detail.data.id === selected &&
      detail.data.flowVersionId === version.id
    )
      setRun(detail.data, version);
  }, [detail.data, selected, version, setRun]);
  return detail;
}

function useRuns(editable: boolean) {
  const [flow, run, version, setRun] = useBuilderStateContext((state) => [
    state.flow,
    state.run,
    state.flowVersion,
    state.setRun,
  ]);
  const [selected, select] = useState<string>();
  const list = useQuery({
    queryKey: ['veritly-runs', flow.id],
    queryFn: () =>
      flowRunsApi.list({
        flowId: [flow.id],
        projectId: flow.projectId,
        limit: 30,
      }),
    refetchInterval: 5000,
  });
  const detail = useWatch(selected);
  const view = useMutation({
    mutationFn: async (id: string) => {
      const item = await flowRunsApi.getPopulated(id);
      const saved = await flowsApi.get(flow.id, {
        versionId: item.flowVersionId,
      });
      setRun(item, saved.version);
      select(id);
    },
  });
  const retry = useMutation({
    mutationFn: async () => {
      if (!run || !editable)
        throw new Error('Only the owner can retry this run');
      const item = await flowRunsApi.retry(run.id, {
        projectId: flow.projectId,
        strategy: FlowRetryStrategy.FROM_FAILED_STEP,
      });
      setRun(item, version);
      select(item.id);
      await detail.refetch();
      await list.refetch();
    },
  });
  return { list, detail, view, retry, run };
}

export function VeritlyRuns(props: { editable: boolean }) {
  const state = useRuns(props.editable);
  return (
    <div className="relative z-40 flex h-9 shrink-0 items-center gap-3 border-b bg-background px-3 text-xs">
      <VeritlyHook editable={props.editable} />
      <label htmlFor="veritly-run">Runs</label>
      <select
        id="veritly-run"
        aria-label="Run history"
        className="min-w-0 max-w-80 bg-background"
        value={state.run?.id || ''}
        onChange={(event) => state.view.mutate(event.target.value)}
      >
        <option value="" disabled>
          Choose a run
        </option>
        {state.list.data?.data.map((item) => (
          <option key={item.id} value={item.id}>
            {new Date(item.created).toLocaleString()} · {item.status}
          </option>
        ))}
      </select>
      {props.editable && state.run && isFailedState(state.run.status) && (
        <Button
          size="sm"
          variant="outline"
          loading={state.retry.isPending}
          onClick={() => state.retry.mutate()}
        >
          Retry failed step
        </Button>
      )}
      {(state.list.isError ||
        state.detail.isError ||
        state.view.isError ||
        state.retry.isError) && (
        <span role="alert" className="text-destructive">
          Could not load or retry the run. Reconnect and try again.
        </span>
      )}
    </div>
  );
}
