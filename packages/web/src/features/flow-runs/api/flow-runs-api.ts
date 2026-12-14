import {
  CountFlowRunsByStatusRequest,
  CountFlowRunsByStatusResponse,
  FlowRun,
  FlowRunWithRetryError,
  ListFlowRunsRequestQuery,
  RetryFlowRequestBody,
  TestFlowRunRequestBody,
  WebsocketServerEvent,
  WebsocketClientEvent,
  CreateStepRunRequestBody,
  SeekPage,
  BulkActionOnRunsRequestBody,
  BulkArchiveActionOnRunsRequestBody,
  BulkCancelFlowRequestBody,
  UpdateRunProgressRequest,
} from '@activepieces/shared';
import { Socket } from 'socket.io-client';

import { api } from '@/lib/api';

type TestStepParams = {
  request: CreateStepRunRequestBody;
};
export const flowRunsApi = {
  list(request: ListFlowRunsRequestQuery): Promise<SeekPage<FlowRun>> {
    return api.get<SeekPage<FlowRun>>('/v1/flow-runs', request);
  },
  countByStatus(
    request: CountFlowRunsByStatusRequest,
  ): Promise<CountFlowRunsByStatusResponse> {
    return api.get<CountFlowRunsByStatusResponse>(
      '/v1/flow-runs/count-by-status',
      request,
    );
  },
  getPopulated(id: string): Promise<FlowRun> {
    return api.get<FlowRun>(`/v1/flow-runs/${id}`, undefined, {
      timeout: 5000,
    });
  },
  bulkRetry(
    request: BulkActionOnRunsRequestBody,
  ): Promise<FlowRunWithRetryError[]> {
    return api.post<FlowRunWithRetryError[]>('/v1/flow-runs/retry', request);
  },
  bulkCancel(request: BulkCancelFlowRequestBody): Promise<FlowRun[]> {
    return api.post<FlowRun[]>('/v1/flow-runs/cancel', request);
  },
  bulkArchive(request: BulkArchiveActionOnRunsRequestBody): Promise<void> {
    return api.post<void>('/v1/flow-runs/archive', request);
  },
  retry(flowRunId: string, request: RetryFlowRequestBody): Promise<FlowRun> {
    return api.post<FlowRun>(`/v1/flow-runs/${flowRunId}/retry`, request);
  },
  // The socket keeps the WorkOS credentials from its upgrade. Start with the
  // current browser session and never enqueue a mutation for reconnect.
  test(
    request: TestFlowRunRequestBody & { projectId: string },
  ): Promise<FlowRun> {
    return api.post<FlowRun>('/v1/flow-runs/test', request).catch((err) => {
      if (api.isError(err) && err.response?.status === 401)
        throw new Error('Your session expired. Sign in again.');
      if (api.isError(err) && err.response?.status === 403)
        throw new Error('Check your project access and who owns this flow.');
      throw new Error(
        'Could not confirm the start. Check Runs before trying again.',
      );
    });
  },
  async subscribeToTestFlowOrManualRun(
    socket: Socket,
    request: TestFlowRunRequestBody,
    onUpdate: (
      response: Pick<UpdateRunProgressRequest, 'flowRun' | 'step'>,
    ) => void,
    isForManualTrigger: boolean,
  ): Promise<void> {
    const started = getInitialRun(
      socket,
      request.flowVersionId,
      isForManualTrigger,
    );
    socket.emit(
      isForManualTrigger
        ? WebsocketServerEvent.MANUAL_TRIGGER_RUN_STARTED
        : WebsocketServerEvent.TEST_FLOW_RUN,
      request,
    );
    flowRunsApi.follow({ socket, initialRun: await started, onUpdate });
  },
  follow({ socket, initialRun, onUpdate }: {
    socket: Socket;
    initialRun: FlowRun;
    onUpdate: (
      response: Pick<UpdateRunProgressRequest, 'flowRun' | 'step'>,
    ) => void;
  }) {
    onUpdate({
      flowRun: initialRun,
    });
    const handleUpdateRunProgress = (response: UpdateRunProgressRequest) => {
      if (response.flowRun.id === initialRun.id) {
        onUpdate(response);
        if (response.flowRun.finishTime) {
          socket.off(
            WebsocketClientEvent.UPDATE_RUN_PROGRESS,
            handleUpdateRunProgress,
          );
        }
      }
    };
    socket.on(
      WebsocketClientEvent.UPDATE_RUN_PROGRESS,
      handleUpdateRunProgress,
    );
  },
  async testStep(params: TestStepParams): Promise<{ runId: string }> {
    const { request } = params;
    const stepRun = await api.any<FlowRun>('/v1/sample-data/test-step', {
      method: 'POST',
      data: request,
      timeout: 5000,
    });
    return { runId: stepRun.id };
  },
};
function getInitialRun(
  socket: Socket,
  flowVersionId: string,
  forManualTrigger: boolean,
): Promise<FlowRun> {
  return new Promise<FlowRun>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(WebsocketClientEvent.MANUAL_TRIGGER_RUN_STARTED, onRunStarted);
      socket.off(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, onRunStarted);
      reject(new Error('The run did not start. Reconnect and try again.'));
    }, 5000);
    const onRunStarted = (run: FlowRun) => {
      if (run.flowVersionId !== flowVersionId) {
        return;
      }
      clearTimeout(timer);
      if (forManualTrigger) {
        socket.off(
          WebsocketClientEvent.MANUAL_TRIGGER_RUN_STARTED,
          onRunStarted,
        );
      } else {
        socket.off(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, onRunStarted);
      }
      resolve(run);
    };

    if (forManualTrigger) {
      socket.on(WebsocketClientEvent.MANUAL_TRIGGER_RUN_STARTED, onRunStarted);
    } else {
      socket.on(WebsocketClientEvent.TEST_FLOW_RUN_STARTED, onRunStarted);
    }
  });
}
