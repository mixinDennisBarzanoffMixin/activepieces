// @vitest-environment jsdom
/* eslint-disable testing-library/no-unnecessary-act -- React DOM roots require act; these are not Testing Library render calls. */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { VeritlyInput } from './veritly-input';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.useRealTimers());

it('keeps typing local and flushes the latest text before leaving the field', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const changes: string[] = [];
  await act(() =>
    root.render(
      <VeritlyInput value="" change={(value) => changes.push(value)} />,
    ),
  );
  const input = host.querySelector('input')!;
  input.focus();
  for (const value of ['a', 'ab', 'abc']) {
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(100);
    });
  }
  expect(input.value).toBe('abc');
  expect(changes).toEqual([]);
  await act(() => input.blur());
  expect(changes).toEqual(['abc']);
  await act(() => vi.advanceTimersByTime(500));
  expect(changes).toEqual(['abc']);
  await act(() => root.unmount());
  host.remove();
});

it('saves after a pause and flushes a pending edit when the inspector closes', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const changes: string[] = [];
  await act(() =>
    root.render(
      <VeritlyInput
        value=""
        multiline
        change={(value) => changes.push(value)}
      />,
    ),
  );
  const input = host.querySelector('textarea')!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('first');
  await act(() => vi.advanceTimersByTime(400));
  expect(changes).toEqual(['first']);
  await type('latest');
  await act(() => root.unmount());
  expect(changes).toEqual(['first', 'latest']);
});
