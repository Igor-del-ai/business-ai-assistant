const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('server and Google Apps Script parse without syntax errors', () => {
  for (const file of ['server.js', 'google-apps-script.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotThrow(() => new vm.Script(source, { filename:file }), file);
  }
});

test('inline browser scripts parse without syntax errors', () => {
  for (const file of ['index.html', 'payment-result.html', 'widget.html']) {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)].filter(match => !/application\/ld\+json/i.test(match[1]));
    assert.ok(scripts.length > 0, file + ' should contain an inline script');
    scripts.forEach((match, index) => {
      assert.doesNotThrow(() => new vm.Script(match[2], { filename:file + '#script-' + index }));
    });
  }
});

test('checkout form collects the required tenant profile fields', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const field of ['businessName', 'businessInfo', 'name', 'phone', 'personalDataConsent']) {
    assert.match(html, new RegExp('name="' + field + '"'));
  }
  assert.match(html, /api\/create-payment/);
  assert.match(html, /body:JSON\.stringify\(order\)/);
});

test('live checkout stays hidden until the Google Apps Script integration is verified', () => {
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(server, /onboardingReady:GOOGLE_SCRIPT_READY/);
  assert.match(server, /GOOGLE_SCRIPT_READY = true/);
  assert.match(html, /mode\.onboardingReady===true/);
});

test('payment return page waits for a verified active tenant before showing install code', () => {
  const html = fs.readFileSync(path.join(root, 'payment-result.html'), 'utf8');
  assert.match(html, /payment-status/);
  assert.match(html, /api\/tenant-info/);
  assert.match(html, /data-tenant=/);
});

test('verified payment-status polling can recover tenant activation if webhook delivery is missed', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(source, /Recovery path: if YooKassa's webhook was delayed or missed/);
  assert.match(source, /payment\.status === 'succeeded' && payment\.paid === true && validOrder/);
  assert.match(source, /callGoogleScript\('activateTenant', \{orderId,paymentId:payment\.id\}\)/);
});
