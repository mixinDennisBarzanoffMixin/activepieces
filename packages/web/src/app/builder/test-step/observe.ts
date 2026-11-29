import {
  isFlowRunStateTerminal,
  StepOutputStatus,
  StepRunResponse,
  WebsocketClientEvent,
} from '@activepieces/shared';
import { t } from 'i18next';
import { Socket } from 'socket.io-client';

import { flowRunsApi } from '@/features/flow-runs';

export function observe(opts: {
  socket: Socket;
  run: string;
  step: string;
  finish: (response: StepRunResponse) => void;
  progress: (response: StepRunResponse) => void;
}) {
  let active = true;
  const started = Date.now();
  const finish = (response: StepRunResponse) => {
    if (!active || response.runId !== opts.run) return;
    stop();
    opts.finish(response);
  };
  const fail = () =>
    finish({
      runId: opts.run,
      success: false,
      input: undefined,
      output: undefined,
      standardOutput: '',
      standardError: t(
        'The step could not finish. Check the connection and test it again.',
      ),
    });
  const poll = async () => {
    if (!active) return;
    if (Date.now() - started > 10 * 60 * 1000) return fail();
    try {
      const run = await flowRunsApi.getPopulated(opts.run);
      if (!active) return;
      if (
        !isFlowRunStateTerminal({
          status: run.status,
          ignoreInternalError: false,
        })
      )
        return;
      const step = run.steps?.[opts.step];
      if (!step) return fail();
      finish({
        runId: opts.run,
        success:
          step.status === StepOutputStatus.SUCCEEDED ||
          step.status === StepOutputStatus.PAUSED,
        input: step.input,
        output: step.output,
        standardError:
          typeof step.errorMessage === 'string' ? step.errorMessage : '',
        standardOutput: '',
      });
    } catch {
      fail();
    }
  };
  const timer = setInterval(() => void poll(), 1000);
  function stop() {
    active = false;
    clearInterval(timer);
    opts.socket.off(WebsocketClientEvent.TEST_STEP_FINISHED, finish);
    opts.socket.off(WebsocketClientEvent.TEST_STEP_PROGRESS, opts.progress);
    opts.socket.off('disconnect', fail);
    opts.socket.off('connect_error', fail);
  }
  opts.socket.on(WebsocketClientEvent.TEST_STEP_FINISHED, finish);
  opts.socket.on(WebsocketClientEvent.TEST_STEP_PROGRESS, opts.progress);
  opts.socket.on('disconnect', fail);
  opts.socket.on('connect_error', fail);
  void poll();
  return stop;
}
