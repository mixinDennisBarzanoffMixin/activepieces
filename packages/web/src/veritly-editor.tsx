import './polyfills';
import './i18n';

import {
  AuthenticationResponse,
  isNil,
  PopulatedFlow,
  Permission,
} from '@activepieces/shared';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { jwtDecode } from 'jwt-decode';
import React, {
  StrictMode,
  Suspense,
  useContext,
  useEffect,
  useState,
} from 'react';
import { MemoryRouter } from 'react-router-dom';

import { BuilderStateContext } from '@/app/builder/builder-hooks';
import { BuilderStateProvider } from '@/app/builder/state/builder-state-provider';
import { queryClient } from '@/app/query-client';
import { ApErrorDialog } from '@/components/custom/ap-error-dialog/ap-error-dialog';
import { LoadingSpinner } from '@/components/custom/spinner';
import {
  EmbeddingProvider,
  useEmbedding,
} from '@/components/providers/embed-provider';
import { SocketProvider } from '@/components/providers/socket-provider';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { flowsApi, sampleDataHooks } from '@/features/flows';
import { useAuthorization } from '@/hooks/authorization-hooks';
import { api, setVeritlyProjectId } from '@/lib/api';
import { authenticationSession } from '@/lib/authentication-session';

import { VeritlyBuilder } from './veritly-builder';
import { VeritlyHistory, VeritlyHistoryVersions } from './veritly-history';
import { VeritlyRuns } from './veritly-runs';
import { ActivepiecesSave } from './veritly-save';

export type VeritlyAutomationEditorProps = {
  flowId: string;
  path: string;
  name?: string;
  projectId: string;
  services: { data: string; office: string };
  theme: 'light' | 'dark';
  people: Record<string, string>;
  view?: 'runs';
  run?: string;
  history?: VeritlyHistoryVersions;
};

type RootProps = VeritlyAutomationEditorProps & {
  active: boolean;
  register: (flush: (() => Promise<void>) | undefined) => void;
  failed: (error: Error) => void;
};

function VeritlyFlush(
  props: Pick<RootProps, 'register'> & { enabled: boolean },
) {
  const store = useContext(BuilderStateContext);
  if (!store) throw new Error('Missing Activepieces builder store');
  const register = props.register;

  useEffect(() => {
    if (!props.enabled) {
      register(() => Promise.resolve());
      return () => register(undefined);
    }
    const save = new ActivepiecesSave(store);
    register(() => save.flush());
    window.addEventListener('beforeunload', save.protect);
    return () => {
      window.removeEventListener('beforeunload', save.protect);
      register(undefined);
    };
  }, [register, store, props.enabled]);

  return null;
}

function VeritlyAutomationEditor(props: RootProps) {
  const permissions = useAuthorization();
  useEffect(() => {
    setVeritlyProjectId(props.projectId);
  }, [props.projectId]);

  const flow = useQuery<PopulatedFlow, Error>({
    queryKey: ['veritly-flow', props.flowId, props.projectId],
    queryFn: () => flowsApi.get(props.flowId),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const sample = sampleDataHooks.useSampleDataForFlow(
    flow.data?.version,
    flow.data?.projectId,
  );
  const input = sampleDataHooks.useSampleDataInputForFlow(
    flow.data?.version,
    flow.data?.projectId,
  );

  useEffect(() => {
    if (flow.error) props.failed(flow.error);
  }, [flow.error, props.failed]);

  if (
    flow.isLoading ||
    sample.isLoading ||
    input.isLoading ||
    permissions.isFetchingProjectRole
  ) {
    return (
      <div className="bg-background flex h-full w-full items-center justify-center">
        <LoadingSpinner isLarge={true} />
      </div>
    );
  }

  if (isNil(flow.data) || flow.isError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
        <div className="font-medium text-foreground">
          Automation flow not found
        </div>
        <div>{props.name || props.path}</div>
      </div>
    );
  }

  const readonly = !permissions.checkAccess(Permission.WRITE_FLOW);
  return (
    <ReactFlowProvider>
      <BuilderStateProvider
        flow={flow.data}
        flowVersion={flow.data.version}
        readonly={readonly}
        hideTestWidget={true}
        run={null}
        outputSampleData={sample.data ?? {}}
        inputSampleData={input.data ?? {}}
      >
        <VeritlyFlush register={props.register} enabled={!readonly} />
        <VeritlyBuilder
          active={props.active}
          people={props.people}
          editable={!readonly}
          project={props.projectId}
          services={props.services}
        />
      </BuilderStateProvider>
    </ReactFlowProvider>
  );
}

function VeritlySession(
  props: React.PropsWithChildren<Pick<RootProps, 'projectId' | 'failed'>>,
) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    authenticationSession.clearSession();
    setVeritlyProjectId(props.projectId);
  }, [props.projectId]);

  const session = useQuery<AuthenticationResponse, Error>({
    queryKey: ['veritly-session', props.projectId],
    queryFn: () => {
      setVeritlyProjectId(props.projectId);
      return api.get('/v1/veritly/session');
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (session.error) props.failed(session.error);
  }, [session.error, props.failed]);

  useEffect(() => {
    if (!session.data) return;
    if (!isValidSession(session.data)) {
      authenticationSession.clearSession();
      setReady(false);
      return;
    }
    authenticationSession.saveResponse(session.data, true);
    setReady(true);
  }, [session.data]);

  if (session.isError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
        <div className="font-medium text-foreground">
          Automation session not available
        </div>
        <div>{session.error.message}</div>
      </div>
    );
  }

  if (session.data && !isValidSession(session.data)) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
        <div className="font-medium text-foreground">
          Automation session is invalid
        </div>
      </div>
    );
  }

  if (session.isLoading || !ready) {
    return (
      <div className="bg-background flex h-full w-full items-center justify-center">
        <LoadingSpinner isLarge={true} />
      </div>
    );
  }

  return <>{props.children}</>;
}

function isValidSession(session: AuthenticationResponse) {
  if (!session.token || session.token.split('.').length !== 3) return false;
  try {
    jwtDecode(session.token);
    return true;
  } catch {
    return false;
  }
}

function VeritlyEmbedding(props: React.PropsWithChildren) {
  const { setEmbedState } = useEmbedding();

  useEffect(() => {
    setEmbedState((state) => ({
      ...state,
      isEmbedded: true,
      hideSideNav: true,
      hideFlowsPageNavbar: true,
      disableNavigationInBuilder: true,
      hideFolders: true,
      hideTables: true,
      hideExportAndImportFlow: true,
      useDarkBackground: false,
      hideHomeButtonInBuilder: true,
      emitHomeButtonClickedEvent: false,
      homeButtonIcon: 'back',
      hideDuplicateFlow: true,
      hidePageHeader: false,
    }));
  }, [setEmbedState]);

  return <>{props.children}</>;
}

export default function VeritlyAutomationEditorRoot(props: RootProps) {
  return (
    <StrictMode>
      <EmbeddingProvider>
        <VeritlyEmbedding>
          <div className="h-screen min-h-0 w-screen overflow-hidden bg-background text-foreground">
            <QueryClientProvider client={queryClient}>
              <VeritlySession {...props}>
                <SocketProvider>
                  <TooltipProvider>
                    <MemoryRouter
                      key={`${props.view ?? 'flow'}:${props.flowId}:${
                        props.run ?? ''
                      }`}
                      initialEntries={[
                        props.view === 'runs'
                          ? props.run
                            ? `/projects/${props.projectId}/runs/${props.run}`
                            : `/projects/${props.projectId}/runs?flowId=${props.flowId}`
                          : `/projects/${props.projectId}/flows/${props.flowId}`,
                      ]}
                    >
                      <Suspense fallback={<LoadingSpinner isLarge={true} />}>
                        {props.history ? (
                          <VeritlyHistory
                            flowId={props.flowId}
                            projectId={props.projectId}
                            history={props.history}
                            loaded={() =>
                              props.register(() => Promise.resolve())
                            }
                            failed={props.failed}
                          />
                        ) : props.view === 'runs' ? (
                          <VeritlyRuns {...props} />
                        ) : (
                          <VeritlyAutomationEditor {...props} />
                        )}
                      </Suspense>
                    </MemoryRouter>
                    <Toaster position="bottom-right" />
                    <ApErrorDialog />
                  </TooltipProvider>
                </SocketProvider>
              </VeritlySession>
            </QueryClientProvider>
          </div>
        </VeritlyEmbedding>
      </EmbeddingProvider>
    </StrictMode>
  );
}
