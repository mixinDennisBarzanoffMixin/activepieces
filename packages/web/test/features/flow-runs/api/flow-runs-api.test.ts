// @vitest-environment jsdom

import axios, { type AxiosAdapter } from 'axios';
import { io } from 'socket.io-client';
import { afterEach, expect, it, vi } from 'vitest';

import { flowRunsApi } from '@/features/flow-runs/api/flow-runs-api';
import { setVeritlyProjectId } from '@/lib/api';

const adapter = axios.defaults.adapter;
const request = { projectId: 'workspace', flowVersionId: 'version' };

afterEach(() => {
  axios.defaults.adapter = adapter;
});

it('uses the browser session for each embedded run', async () => {
  const send = vi.fn<AxiosAdapter>(async (config) => ({
    config,
    data: { id: 'run' },
    headers: {},
    status: 200,
    statusText: 'OK',
  }));
  axios.defaults.adapter = send;
  setVeritlyProjectId('project_example');
  const socket = io({ autoConnect: false, forceNew: true });
  const onUpdate = vi.fn();
  const first = await flowRunsApi.test(request);
  flowRunsApi.follow({ socket, initialRun: first, onUpdate });
  const second = await flowRunsApi.test(request);
  flowRunsApi.follow({ socket, initialRun: second, onUpdate });
  expect(onUpdate).toHaveBeenCalledTimes(2);
  expect(socket.sendBuffer).toHaveLength(0);
  socket.off();
  expect(send).toHaveBeenCalledTimes(2);
  for (const [config] of send.mock.calls) {
    expect(config.method).toBe('post');
    expect(config.url).toMatch(/\/v1\/flow-runs\/test$/);
    expect(config.withCredentials).toBe(true);
    expect(config.headers.get('x-veritly-project-id')).toBe('project_example');
    expect(config.headers.get('Authorization')).toBeUndefined();
    expect(JSON.parse(config.data)).toEqual(request);
  }
});

it('does not replay a start after losing the response', async () => {
  const send = vi
    .fn<AxiosAdapter>()
    .mockRejectedValue(new Error('Response lost'));
  axios.defaults.adapter = send;
  setVeritlyProjectId('project_example');
  await expect(flowRunsApi.test(request)).rejects.toThrow('Check Runs');
  expect(send).toHaveBeenCalledTimes(1);
});
