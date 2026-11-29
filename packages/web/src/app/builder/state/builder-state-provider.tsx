import { Permission } from '@activepieces/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import {
  BuilderInitialState,
  BuilderStateContext,
  BuilderStore,
  createBuilderStore,
} from '@/app/builder/builder-hooks';
import { useSocket } from '@/components/providers/socket-provider';
import { projectHooks } from '@/features/projects';
import { useAuthorization } from '@/hooks/authorization-hooks';

import { pendingTests } from '../test-step/pending';

type BuilderStateProviderProps = Omit<
  React.PropsWithChildren<BuilderInitialState>,
  'socket' | 'queryClient'
>;

export function BuilderStateProvider({
  children,
  outputSampleData: sampleData,
  inputSampleData: sampleDataInput,
  ...props
}: BuilderStateProviderProps) {
  const storeRef = useRef<BuilderStore>(undefined);
  const { checkAccess } = useAuthorization();
  const readonly = !checkAccess(Permission.WRITE_FLOW) || props.readonly;
  projectHooks.useReloadPageIfProjectIdChanged(props.flow.projectId);
  const socket = useSocket();
  const queryClient = useQueryClient();
  if (!storeRef.current) {
    storeRef.current = createBuilderStore({
      ...props,
      readonly,
      outputSampleData: sampleData,
      inputSampleData: sampleDataInput,
      socket,
      queryClient,
    });
  }

  const store = storeRef.current;
  useEffect(() => {
    pendingTests
      .read(props.flow.id)
      .forEach((entry) =>
        store
          .getState()
          .addActionTestListener({ runId: entry.run, stepName: entry.step }),
      );
    return () =>
      Object.values(store.getState().stepTestListeners).forEach((entry) =>
        entry?.stop(),
      );
  }, [store, props.flow.id]);

  return (
    <BuilderStateContext.Provider value={storeRef.current}>
      {children}
    </BuilderStateContext.Provider>
  );
}
