import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker';

test('Worker health fails closed when D1 is not configured', async () => {
  const response = await worker.fetch(
    new Request('https://rockit.test/v1/health'),
    {} as never,
    {} as never
  );

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: 'SERVICE_UNAVAILABLE',
    code: 'D1_UNAVAILABLE',
  });
});

test('Worker health reports the deployed commit only when D1 is ready', async () => {
  const response = await worker.fetch(
    new Request('https://rockit.test/v1/health'),
    {
      DB: {
        prepare: () => ({ first: async () => ({ ok: 1 }) }),
      },
      BUILD_COMMIT: 'commit-123',
    } as never,
    {} as never
  );

  assert.equal(response.status, 200);
  const health = (await response.json()) as Record<string, unknown>;
  assert.equal(health.commit_sha, 'commit-123');
  assert.equal(health.d1_connected, true);
});

test('unprotected Worker stream and evidence routes are not publicly reachable', async () => {
  const requests = [
    new Request('https://rockit.test/v1/worker/streams/tenant/project/stream/events'),
    new Request('https://rockit.test/v1/worker/evidence/private/key'),
    new Request('https://rockit.test/v1/worker/streams/tenant/project/stream/append', {
      method: 'POST',
      body: JSON.stringify({ event_hash: 'untrusted' }),
    }),
  ];

  for (const request of requests) {
    const response = await worker.fetch(request, {} as never, {} as never);
    assert.equal(response.status, 404);
  }
});

test('Worker queue messages are retried until a durable processor is available', async () => {
  let acknowledged = 0;
  let retried = 0;
  const batch = {
    messages: [
      {
        ack: () => acknowledged++,
        retry: () => retried++,
      },
    ],
  };

  await worker.queue(batch as never, {} as never);

  assert.equal(acknowledged, 0);
  assert.equal(retried, 1);
});
