const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const port = 18000 + (process.pid % 10000);
const base = 'http://127.0.0.1:' + port;
let server;

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      GROQ_API_KEY: '',
      GOOGLE_SCRIPT_URL: '',
      LEAD_SECRET: '',
      PAYMENT_ENABLED: 'false',
      PAYMENT_TEST_MODE: 'false',
      TENANTS_JSON: JSON.stringify({
        'test-company': {
          businessName: 'Тестовая компания',
          businessInfo: 'Услуга: консультация. Стоимость уточняется.',
          googleScriptUrl: 'https://script.google.com/macros/s/test-deployment/exec',
          leadSecret: 'test-secret-that-is-longer-than-24',
          privacyUrl: 'https://example.com/privacy'
        }
      })
    },
    stdio: 'ignore'
  });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + '/health');
      if (response.ok) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('API did not start for tests');
});

after(() => {
  if (server && !server.killed) server.kill();
});

test('health reports API and lead storage status without secrets', async () => {
  const response = await fetch(base + '/health');
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.mode, 'free_faq');
  assert.equal(data.aiConfigured, false);
  assert.equal(data.aiProviderReady, false);
  assert.equal(data.aiModel, null);
  assert.equal(data.leadStorageConfigured, false);
  assert.equal(data.paymentEnabled, false);
  assert.equal(JSON.stringify(data).includes('SECRET'), false);
});

test('checkout readiness stays closed unless AI and lead storage are verified', async () => {
  const response = await fetch(base + '/api/payment-mode');
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.aiReady, false);
  assert.equal(data.onboardingReady, false);
  assert.equal(data.credentialsConfigured, false);
  assert.equal(data.livePaymentsEnabled, false);
});

test('FAQ fallback answers the demo service question', async () => {
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Какие услуги вы предлагаете?' })
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.mode, 'free_faq');
  assert.match(data.answer, /демонстрационном примере/i);
});

test('chat rejects an empty message', async () => {
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: ' ' })
  });
  assert.equal(response.status, 400);
});

test('chat endpoint applies a per-IP burst limit', async () => {
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' };
  for (let i = 0; i < 30; i++) {
    const response = await fetch(base + '/api/chat', {
      method: 'POST', headers, body: JSON.stringify({ message: 'Привет' })
    });
    assert.equal(response.status, 200);
  }
  const limited = await fetch(base + '/api/chat', {
    method: 'POST', headers, body: JSON.stringify({ message: 'Привет' })
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('live checkout stays disabled unless explicitly enabled', async () => {
  const response = await fetch(base + '/api/create-payment', { method: 'POST' });
  assert.equal(response.status, 503);
});

test('tenant metadata exposes only public business details', async () => {
  const response = await fetch(base + '/api/tenant-info?tenant=test-company');
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.businessName, 'Тестовая компания');
  assert.equal(data.privacyUrl, 'https://example.com/privacy');
  assert.equal(JSON.stringify(data).includes('test-secret'), false);
});

test('tenant chat uses the selected company and safe fallback', async () => {
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Сколько стоит?', tenantId: 'test-company' })
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.match(data.answer, /Тестовая компания/);
  assert.doesNotMatch(data.answer, /1 800/);
});

test('unknown tenant cannot use the demo profile', async () => {
  const response = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Какие услуги?', tenantId: 'not-configured' })
  });
  assert.equal(response.status, 404);
});
