import { useQuery } from '@tanstack/react-query';
import React, { useEffect } from 'react';
import { z } from 'zod';
import { Route, Routes } from 'react-router-dom';

import { FlowRunPage } from '@/app/routes/runs/id';
import { LoadingSpinner } from '@/components/custom/spinner';
import { RunsTable } from '@/features/flow-runs';
import { flowsApi } from '@/features/flows';
import { setVeritlyProjectId } from '@/lib/api';

import type { VeritlyAutomationEditorProps } from './veritly-editor';

type Props = Pick<
  VeritlyAutomationEditorProps,
  'flowId' | 'projectId' | 'people'
> & {
  register: (flush: (() => Promise<void>) | undefined) => void;
  failed: (error: Error) => void;
};

/** One flow's runs through AP's own runs table and run page. */
export function VeritlyRuns(props: Props) {
  const { register, failed } = props;
  useEffect(() => {
    setVeritlyProjectId(props.projectId);
  }, [props.projectId]);
  const flow = useQuery({
    queryKey: ['veritly-runs-flow', props.flowId, props.projectId],
    queryFn: () => flowsApi.get(props.flowId),
    gcTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (flow.error) failed(flow.error);
  }, [flow.error, failed]);
  useEffect(() => {
    if (!flow.data) return;
    register(() => Promise.resolve());
    return () => register(undefined);
  }, [flow.data, register]);
  if (!flow.data) {
    return (
      <div className="bg-background flex h-full w-full items-center justify-center">
        <LoadingSpinner isLarge={true} />
      </div>
    );
  }
  const meta = z
    .object({
      veritly: z.object({
        creatorUserId: z.string(),
        runnerUserId: z.string().optional(),
      }),
    })
    .parse(flow.data.metadata);
  const runner = meta.veritly.runnerUserId || meta.veritly.creatorUserId;
  return (
    <div className="h-full w-full overflow-auto p-4">
      <Routes>
        <Route
          path="/projects/:projectId/runs"
          element={<RunsTable ranAs={props.people[runner] || runner} />}
        />
        <Route path="/projects/:projectId/runs/:runId" element={<FlowRunPage />} />
      </Routes>
    </div>
  );
}
