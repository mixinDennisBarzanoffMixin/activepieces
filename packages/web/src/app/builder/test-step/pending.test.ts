import { afterEach, describe, expect, it, vi } from 'vitest';

import { pendingTests } from './pending';

describe('pending step tests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('restores runs after remount and isolates flows and steps', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    });
    pendingTests.write('first', 'code', 'run');
    pendingTests.write('first', 'next', 'other');
    pendingTests.write('second', 'code', 'isolated');
    expect(pendingTests.read('first')).toEqual([
      { step: 'code', run: 'run' },
      { step: 'next', run: 'other' },
    ]);
    pendingTests.write('first', 'code');
    expect(pendingTests.read('first')).toEqual([
      { step: 'next', run: 'other' },
    ]);
    expect(pendingTests.read('second')).toEqual([
      { step: 'code', run: 'isolated' },
    ]);
    pendingTests.write('first', 'next');
    expect(data.has('flow-step-tests:first')).toBe(false);
  });
});
