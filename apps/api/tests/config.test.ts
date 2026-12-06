import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const configModule = fileURLToPath(new URL('../src/lib/config.ts', import.meta.url));

// Loads config in a fresh process with only the given environment, so the test runner's own
// NODE_ENV or other variables cannot leak into the result.
function loadConfig(environment: Record<string, string>) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', `import(${JSON.stringify(configModule)})`],
    {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/monoprix_test',
        JWT_SECRET: 'monoprix-test-secret-that-is-long-enough',
        ...environment,
      },
      encoding: 'utf8',
    },
  );
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

test('config refuses to start when NODE_ENV is not set explicitly', () => {
  const result = loadConfig({});
  assert.equal(result.ok, false);
  assert.match(result.output, /NODE_ENV/);
});

test('config requires TRUST_PROXY_HOPS in production', () => {
  const result = loadConfig({ NODE_ENV: 'production', API_PUBLIC_URL: 'https://api.example.com' });
  assert.equal(result.ok, false);
  assert.match(result.output, /TRUST_PROXY_HOPS/);
});

test('config refuses mock payments in production', () => {
  const result = loadConfig({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '2', ENABLE_MOCK_PAYMENTS: 'true' });
  assert.equal(result.ok, false);
  assert.match(result.output, /ENABLE_MOCK_PAYMENTS/);
});

test('config accepts a complete production environment', () => {
  const result = loadConfig({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' });
  assert.equal(result.ok, true, result.output);
});

test('development does not require proxy configuration', () => {
  const result = loadConfig({ NODE_ENV: 'development' });
  assert.equal(result.ok, true, result.output);
});
