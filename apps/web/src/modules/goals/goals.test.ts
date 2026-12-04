import { screenplaySchema as schema } from '@inkwell/shared/kernel';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const doc = (text: string) => schema.nodes.doc.create(null, schema.nodes.line.create({ type: 'action' }, text ? schema.text(text) : undefined));
const fetchProgress = vi.fn(async () => new Response());
const sendBeacon = vi.fn(() => true);
const windowEvents = new EventTarget();

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T23:59:50Z'));
  fetchProgress.mockClear();
  sendBeacon.mockClear();
  vi.stubGlobal('fetch', fetchProgress);
  vi.stubGlobal('navigator', { sendBeacon });
  vi.stubGlobal('window', windowEvents);
  vi.stubGlobal('document', { visibilityState: 'visible' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('batches local additions, rebases on remote edits and credits the UTC flush day', async () => {
  const { trackWords } = await import('./goals.js');
  trackWords('doc', doc(''), doc('one two'), true);
  trackWords('doc', doc('one two'), doc('one two three'), false);
  trackWords('doc', doc('one two three'), doc('one two three four'), true);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(fetchProgress).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchProgress).toHaveBeenCalledExactlyOnceWith('/api/progress', expect.objectContaining({
    method: 'POST',
    keepalive: true,
    body: JSON.stringify({ words: 3, pages: 0.02, day: '2026-11-23' }),
  }));
});

test('hiding the document flushes pending progress once through a beacon', async () => {
  const { trackWords, flush } = await import('./goals.js');
  trackWords('doc', doc(''), doc('one two'), true);
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  windowEvents.dispatchEvent(new Event('visibilitychange'));
  expect(sendBeacon).toHaveBeenCalledExactlyOnceWith('/api/progress', expect.any(Blob));
  expect(JSON.parse(await (sendBeacon.mock.calls[0] as unknown as [string, Blob])[1].text())).toEqual({ words: 2, pages: 0.01, day: '2026-11-22' });
  flush();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sendBeacon).toHaveBeenCalledTimes(1);
  expect(fetchProgress).not.toHaveBeenCalled();
});
