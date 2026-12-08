import { useQuery } from '@tanstack/react-query';
import React, { useEffect } from 'react';
import { Route, Routes } from 'react-router-dom';

import { BuilderExtensions } from '@/app/builder/extensions';
import { FlowRunPage } from '@/app/routes/runs/id';
import { LoadingSpinner } from '@/components/custom/spinner';
import { RunsTable } from '@/features/flow-runs';
import { flowsApi } from '@/features/flows';
import { setVeritlyProjectId } from '@/lib/api';

import type { VeritlyAutomationEditorProps } from './veritly-editor';
import { VeritlyRanAs } from './veritly-ran-as';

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
  return (
    <div className="h-full w-full overflow-auto p-4">
      <BuilderExtensions.Provider
        value={{ identity: <VeritlyRanAs people={props.people} /> }}
      >
        <Routes>
          <Route
            path="/projects/:projectId/runs"
            element={<RunsTable people={props.people} />}
          />
          <Route
            path="/projects/:projectId/runs/:runId"
            element={<FlowRunPage />}
          />
        </Routes>
      </BuilderExtensions.Provider>
    </div>
  );
}
