import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:5432/monoprix_test?schema=marketplace_test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = 'monoprix-test-secret-that-is-long-enough';
process.env.NODE_ENV = 'test';
// One reverse proxy (for example Render) sits in front of the API in these tests.
process.env.TRUST_PROXY_HOPS = '1';

const [{ default: app }, { prisma }] = await Promise.all([
  import('../src/app.js'),
  import('../src/lib/db.js'),
]);

let server: ReturnType<typeof app.listen>;
let baseUrl: string;
let originUrl: string;

before(async () => {
  Object.defineProperty(prisma.user, 'findUnique', {
    configurable: true,
    value: async () => null,
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}/api/v1/auth/login`;
  originUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

test('authentication rate limit rejects attempts after the configured threshold', async () => {
  const attempt = () => fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'unknown@example.test', password: 'valid-length-password' }),
  });

  for (let count = 0; count < 15; count += 1) {
    assert.equal((await attempt()).status, 401);
  }
  const limited = await attempt();
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('ratelimit') ?? '', /limit=15/i);
});

test('clients behind a trusted proxy are rate limited by their forwarded address, not the proxy address', async () => {
  const attempt = (forwardedFor: string) => fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor },
    body: JSON.stringify({ email: 'unknown@example.test', password: 'valid-length-password' }),
  });

  for (let count = 0; count < 15; count += 1) {
    assert.equal((await attempt('198.51.100.7')).status, 401);
  }
  assert.equal((await attempt('198.51.100.7')).status, 429);
  // A different client behind the same proxy must not inherit the first client's exhausted budget.
  assert.equal((await attempt('198.51.100.8')).status, 401);
});

test('Monime webhooks are not counted against the shared API rate limit', async () => {
  const forwardedFor = { 'X-Forwarded-For': '198.51.100.9' };
  const cartUrl = `${originUrl}/api/v1/cart`;
  const webhookUrl = `${originUrl}/api/v1/payments/webhooks/monime`;

  // Exhaust the shared API budget for this client using an ordinary route (401 without a session).
  for (let count = 0; count < 300; count += 1) {
    assert.equal((await fetch(cartUrl, { headers: forwardedFor })).status, 401);
  }
  assert.equal((await fetch(cartUrl, { headers: forwardedFor })).status, 429);

  // Signed-webhook traffic from the same client must still be accepted for processing.
  for (let count = 0; count < 5; count += 1) {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monime-signature': 't=1,v1=invalid', ...forwardedFor },
      body: '{}',
    });
    // Rejected by signature verification (401) or missing configuration (503), never by the limiter.
    assert.notEqual(response.status, 429);
  }
});
