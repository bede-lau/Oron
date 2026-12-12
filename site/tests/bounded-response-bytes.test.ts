import assert from 'node:assert/strict';
import test from 'node:test';
import { readBoundedBodyBytes } from '../lib/oron/bounded-response-bytes.ts';

const cleanupModes = ['release', 'cancel-on-error', 'cancel-always', 'cancel-on-overflow'] as const;
const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0xf0, 0x9f, 0x8e, 0xba, 0x00]);

function streamFor(chunks: Uint8Array[], cancelError?: Error, readError?: Error) {
  let next = 0;
  let cancellations = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < chunks.length) controller.enqueue(chunks[next++]);
      else if (readError) controller.error(readError);
      else controller.close();
    },
    cancel() {
      cancellations++;
      if (cancelError) throw cancelError;
    },
  }, { highWaterMark: 0 });
  return { body, cancellations: () => cancellations };
}

test('whole-response bytes and lock ownership are independent of chunk partitions and reader acquisition', async () => {
  for (const cleanup of cleanupModes) {
    for (let first = 0; first <= bytes.length; first++) {
      for (let second = first; second <= bytes.length; second++) {
        const parts = [bytes.subarray(0, first), bytes.subarray(first, second), bytes.subarray(second)];
        for (const preAcquire of [false, true]) {
          const fixture = streamFor(parts);
          const input = preAcquire ? fixture.body.getReader() : fixture.body;
          const actual = await readBoundedBodyBytes(input, bytes.length, () => new Error('unreachable overflow'), cleanup);
          assert.deepEqual(actual, bytes);
          assert.equal(fixture.cancellations(), 0);
          assert.equal(fixture.body.locked, cleanup !== 'release');
        }
      }
    }
  }
});

test('overflow cancels once while preserving caller-specific cancellation error precedence', async () => {
  const tooLarge = new Error('provider byte budget exceeded');
  const cancellation = new Error('fixture cancel interrupted');
  for (const cleanup of cleanupModes) {
    for (const cancelError of [undefined, cancellation]) {
      const fixture = streamFor([bytes, bytes], cancelError);
      const preserveCancellation = cleanup === 'release' || cleanup === 'cancel-on-overflow';
      const expected = preserveCancellation && cancelError ? cancelError : tooLarge;
      await assert.rejects(readBoundedBodyBytes(fixture.body, bytes.length, () => tooLarge, cleanup), error => error === expected);
      assert.equal(fixture.cancellations(), 1);
      assert.equal(fixture.body.locked, cleanup !== 'release');
    }
  }
});

test('body read failures keep their exact error identity after cleanup', async () => {
  const readError = new Error('fixture read interrupted');
  for (const cleanup of cleanupModes) {
    const fixture = streamFor([bytes], undefined, readError);
    await assert.rejects(readBoundedBodyBytes(fixture.body.getReader(), bytes.length, () => new Error('unexpected overflow'), cleanup), error => error === readError);
    assert.equal(fixture.body.locked, cleanup !== 'release');
  }
});
