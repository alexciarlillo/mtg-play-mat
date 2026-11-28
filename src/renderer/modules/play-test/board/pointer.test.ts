import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pointAt, pointAway, POINTER_DELAY_MS, resetPointer } from './pointer';

const setPointer = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.useFakeTimers();
  setPointer.mockClear();
  Object.assign(window, { api: { setPointer } });
  resetPointer();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('pointer', () => {
  it('sends the card under the pointer after a moment', () => {
    pointAt('p1:1');
    expect(setPointer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer.mock.calls).toEqual([['p1:1']]);
  });

  it('crossing from one card to the next sends only the next', () => {
    pointAt('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    pointAway('p1:1');
    pointAt('p1:2');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer.mock.calls).toEqual([['p1:1'], ['p1:2']]);
  });

  it('a late leave from the old card keeps the new one', () => {
    pointAt('p1:2');
    pointAway('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer.mock.calls).toEqual([['p1:2']]);
  });

  it('sends nothing for a quick pass over a card and back off', () => {
    pointAt('p1:1');
    pointAway('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer).not.toHaveBeenCalled();
  });

  it('clears the pointer once it leaves', () => {
    pointAt('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    pointAway('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer.mock.calls).toEqual([['p1:1'], [null]]);
  });

  it('tries a card again after the last send failed', async () => {
    setPointer.mockImplementationOnce(() => Promise.reject(new Error('no')));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    pointAt('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    await vi.runAllTimersAsync();
    pointAway('p1:1');
    pointAt('p1:1');
    vi.advanceTimersByTime(POINTER_DELAY_MS);
    expect(setPointer.mock.calls).toEqual([['p1:1'], ['p1:1']]);
    quiet.mockRestore();
  });
});
