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
  assert.match(server, /if \(!GOOGLE_SCRIPT_READY\) await verifyGoogleAppsScriptConnection\(\)/);
  assert.match(server, /Retry the read-only Apps Script probe/);
  assert.match(server, /GOOGLE_SCRIPT_READY = true/);
  assert.match(html, /mode\.onboardingReady===true/);
  assert.match(html, /attempt<8/);
  assert.match(html, /setTimeout\(resolve,1500\)/);
});

test('payment return page waits for a verified active tenant before showing install code', () => {
  const html = fs.readFileSync(path.join(root, 'payment-result.html'), 'utf8');
  assert.match(html, /payment-status/);
  assert.match(html, /api\/tenant-info/);
  assert.match(html, /data-tenant=/);
  assert.ok(html.indexOf("sessionStorage.removeItem('liniya_payment_id')") > html.indexOf("for(let attempt=0;attempt<5;attempt++)"), 'payment ID must be retained while status and activation are retried');
  assert.match(html, /sessionStorage\.removeItem\('liniya_tenant_id'\)/);
});

test('verified payment-status polling can recover tenant activation if webhook delivery is missed', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(source, /Recovery path: if YooKassa's webhook was delayed or missed/);
  assert.match(source, /payment\.status === 'succeeded' && payment\.paid === true && validOrder/);
  assert.match(source, /callGoogleScript\('activateTenant', \{orderId,paymentId:payment\.id\}\)/);
});


test('Google Apps Script automatically creates, activates and resolves a company profile', () => {
  const sheets = new Map();
  function makeSheet(name) {
    const rows = [];
    return {
      name, rows,
      getLastRow() { return rows.length; },
      appendRow(row) { rows.push(row.slice()); },
      setFrozenRows() {},
      getRange(row, column) {
        return {
          getValue() { return rows[row - 1]?.[column - 1] ?? ''; },
          setValue(value) {
            while (rows.length < row) rows.push([]);
            rows[row - 1][column - 1] = value;
          },
          createTextFinder(value) {
            return {
              matchEntireCell() { return this; },
              findNext() {
                for (let i = 1; i < rows.length; i++) {
                  if (String(rows[i][column - 1]) === String(value)) return { getRow: () => i + 1 };
                }
                return null;
              }
            };
          }
        };
      }
    };
  }
  const spreadsheet = {
    getSheetByName(name) { return sheets.get(name) || null; },
    insertSheet(name) { const sheet = makeSheet(name); sheets.set(name, sheet); return sheet; }
  };
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'LEAD_SECRET' ? 'test-secret' : (key === 'SHEET_ID' ? 'test-sheet-id' : '') }) },
    SpreadsheetApp: { openById: () => spreadsheet },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(value) { return { value, setMimeType() { return this; } }; }
    },
    console
  };
  vm.createContext(context);
  const source = fs.readFileSync(path.join(root, 'google-apps-script.js'), 'utf8');
  vm.runInContext(source, context);
  function post(payload) {
    const output = context.doPost({ postData: { contents: JSON.stringify({ secret: 'test-secret', ...payload }) } });
    return JSON.parse(output.value);
  }
  const orderId = '123e4567-e89b-12d3-a456-426614174000';
  const created = post({
    action: 'createOrder', orderId, businessName: 'Тестовый бизнес',
    businessInfo: 'Консультации и услуги', contactName: 'Тест',
    contact: '+70000000000', website: 'https://example.test'
  });
  assert.equal(created.ok, true);
  assert.equal(created.status, 'pending');
  const activated = post({ action: 'activateTenant', orderId, paymentId: 'test-payment-id' });
  assert.equal(activated.ok, true);
  assert.equal(activated.status, 'active');
  assert.equal(activated.tenantId, 'biz-' + orderId);
  const resolved = post({ action: 'getTenant', tenantId: activated.tenantId });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.tenant.businessName, 'Тестовый бизнес');
  assert.equal(resolved.tenant.businessInfo, 'Консультации и услуги');
  const repeated = post({ action: 'activateTenant', orderId, paymentId: 'test-payment-id' });
  assert.equal(repeated.tenantId, activated.tenantId);
  const lead = post({
    action: 'saveLead', tenantId: activated.tenantId,
    name: 'Посетитель', phone: '+71111111111',
    service: 'Консультация', preferredTime: 'Завтра'
  });
  assert.equal(lead.ok, true);
  assert.equal(lead.sheet, 'Заявки_' + activated.tenantId);
  assert.equal(sheets.get('Заявки_' + activated.tenantId).getLastRow(), 2);
});


test('installed widget loads its iframe from the public static site', () => {
  const source = fs.readFileSync(path.join(root, 'widget.js'), 'utf8');
  assert.match(source, /var frontend='https:\/\/business-ai-assistant-ujae\.onrender\.com'/);
  assert.match(source, /frame\.src=frontend\+'\/widget\.html\?tenant='/);
  assert.doesNotMatch(source, /frame\.src=base\+'\/widget\.html/);
});

test('server refuses to create paid orders unless live AI and spreadsheet probes pass', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(source, /Server-side readiness gate/);
  assert.match(source, /if \(!GOOGLE_SCRIPT_READY\) await verifyGoogleAppsScriptConnection\(\)/);
  assert.match(source, /if \(!GROQ_READY\) await verifyGroqConfiguration\(\)/);
  assert.match(source, /!GOOGLE_SCRIPT_READY \|\| !GROQ_READY \|\| !API_KEY/);
  assert.match(source, /Заказ и оплата не созданы/);
});

test('AI readiness requires a real generated completion, not only model-list access', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(source, /live completion probe succeeded/);
  assert.match(source, /api\.groq\.com\/openai\/v1\/chat\/completions/);
  assert.match(source, /result\.choices\?\.\[0\]\?\.message\?\.content/);
});

test('tenant AI errors are surfaced instead of returning a fake business answer', () => {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(source, /Groq chat request failed:/);
  assert.match(source, /res\.writeHead\(503/);
  assert.doesNotMatch(source, /Groq chat request failed; using safe FAQ fallback/);
});
