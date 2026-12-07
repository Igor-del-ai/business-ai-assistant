const http = require('node:http');
const PORT = process.env.PORT || 10000;
const API_KEY = (process.env.GROQ_API_KEY || '').trim();
const MODEL = (process.env.GROQ_MODEL || 'openai/gpt-oss-20b').trim();
let GROQ_READY = false;
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Студия Линия';
const BUSINESS_INFO = process.env.BUSINESS_INFO || 'Демонстрационные, вымышленные данные салона красоты «Студия Линия». Услуги: женская стрижка — 1 800 ₽; мужская стрижка — 1 200 ₽; укладка — от 1 500 ₽; окрашивание — от 4 500 ₽. График в примере: ежедневно с 10:00 до 20:00. Адрес, способы оплаты, длительность процедур, имена мастеров, правила отмены и реальные свободные окна не заданы — их нужно уточнять у администратора. Запись предварительная через форму на сайте.';
const GOOGLE_SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL || '';
const LEAD_SECRET = process.env.LEAD_SECRET || '';
const TEST_ORDER_TOKEN = process.env.TEST_ORDER_TOKEN || '';
const allowedOrigin = process.env.ALLOWED_ORIGIN || 'https://business-ai-assistant-ujae.onrender.com';
// Public origin used for payment return links; set this to the buyer's public HTTPS site.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || allowedOrigin).replace(/\\/+$/, '');
const PAYMENT_TEST_MODE = process.env.PAYMENT_TEST_MODE === 'true';
const YOOKASSA_SHOP_ID = PAYMENT_TEST_MODE ? (process.env.TEST_YOOKASSA_SHOP_ID || '') : (process.env.YOOKASSA_SHOP_ID || '');
const YOOKASSA_SECRET_KEY = PAYMENT_TEST_MODE ? (process.env.TEST_YOOKASSA_SECRET_KEY || '') : (process.env.YOOKASSA_SECRET_KEY || '');
const DEFAULT_TENANT_ID = process.env.DEFAULT_TENANT_ID || 'demo';

function loadTenantConfigs() {
  let parsed = {};
  try {
    parsed = JSON.parse(process.env.TENANTS_JSON || '{}');
  } catch (_) {
    console.error('TENANTS_JSON is invalid JSON; named tenant routing is disabled.');
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const result = {};
  for (const [id, item] of Object.entries(parsed)) {
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id) || !item || typeof item !== 'object') continue;
    let scriptUrl = '';
    try {
      const u = new URL(String(item.googleScriptUrl || ''));
      if (u.protocol === 'https:' && u.hostname === 'script.google.com' && u.pathname.includes('/macros/s/')) scriptUrl = u.toString();
    } catch (_) {}
    const businessName = String(item.businessName || '').trim().slice(0,120);
    const businessInfo = String(item.businessInfo || '').trim().slice(0,12000);
    const leadSecret = String(item.leadSecret || '');
    let privacyUrl = '';
    try {
      const p = new URL(String(item.privacyUrl || ''));
      if (p.protocol === 'https:' && p.username === '' && p.password === '') privacyUrl = p.toString();
    } catch (_) {}
    if (!businessName || !businessInfo || !scriptUrl || !privacyUrl || leadSecret.length < 24) continue;
    result[id] = { id, businessName, businessInfo, googleScriptUrl:scriptUrl, leadSecret, privacyUrl };
  }
  return result;
}
const TENANTS = loadTenantConfigs();
let GOOGLE_SCRIPT_READY = false;
function resolveTenant(id) {
  if (!id || id === DEFAULT_TENANT_ID) {
    return { id:DEFAULT_TENANT_ID, businessName:BUSINESS_NAME, businessInfo:BUSINESS_INFO,
      googleScriptUrl:GOOGLE_SCRIPT_URL, leadSecret:LEAD_SECRET, privacyUrl:allowedOrigin + '/privacy.html', isDefault:true };
  }
  return TENANTS[id] || null;
}
async function callGoogleScript(action, payload) {
  if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) throw new Error('Google Apps Script is not configured');
  const response = await fetch(GOOGLE_SCRIPT_URL, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({secret:LEAD_SECRET, action, ...payload})
  });
  const raw = await response.text();
  let result;
  try { result = JSON.parse(raw); } catch (_) { throw new Error('Google Apps Script returned invalid JSON'); }
  if (!response.ok || !result || result.ok !== true) throw new Error('Google Apps Script action failed: ' + String(result && result.error || response.status));
  return result;
}
async function resolveTenantAsync(id) {
  const local = resolveTenant(id);
  if (local || !id || id === DEFAULT_TENANT_ID) return local;
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(id)) return null;
  try {
    const result = await callGoogleScript('getTenant', {tenantId:id});
    const item = result.tenant;
    if (!item || item.status !== 'active' || !item.businessName || !item.businessInfo) return null;
    return {id:item.id,businessName:String(item.businessName).slice(0,120),
      businessInfo:String(item.businessInfo).slice(0,12000),googleScriptUrl:GOOGLE_SCRIPT_URL,
      leadSecret:LEAD_SECRET,privacyUrl:allowedOrigin+'/privacy.html',isDefault:false};
  } catch (e) {
    console.error('Tenant lookup failed:', String(e.message || e).slice(0,160));
    return null;
  }
}
function safeTenantAnswer(tenant) {
  return 'Здравствуйте! Я онлайн-помощник компании «' + tenant.businessName +
    '». Сейчас интеллектуальные ответы временно недоступны. Чтобы получить точную консультацию, оставьте заявку через форму на сайте.';
}

// Lightweight per-instance abuse protection for the current single-client pilot.
// Limits reset on restart/deploy; use a shared store before scaling to multiple instances.
const rateBuckets = new Map();
function clientKey(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  return forwarded.length ? forwarded[forwarded.length - 1] : (req.socket.remoteAddress || 'unknown');
}
function enforceRateLimit(req, res, scope, limit, windowMs) {
  const now = Date.now();
  const key = scope + ':' + clientKey(req);
  let bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [entry, value] of rateBuckets) if (now >= value.resetAt) rateBuckets.delete(entry);
  }
  if (bucket.count <= limit) return false;
  const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  res.writeHead(429, {'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':String(retryAfter)});
  res.end(JSON.stringify({error:'Слишком много запросов. Попробуйте позже.'}));
  return true;
}

function freeAnswer(message) {
  const q = message.toLowerCase();
  if (/привет|здравств|добрый день|добрый вечер/.test(q)) return 'Здравствуйте! Я онлайн-помощник демонстрационного салона красоты «Студия Линия». Подскажу по услугам, примерным ценам и записи.';
  // Booking intent must be checked before service/price keywords.
  if (/запис|заявк|заказать|связаться|хочу на при[её]м|нужна запись|свободн|сегодня|завтра/.test(q)) return 'Важно: это демонстрационный чат на условных данных. Он не создаёт запись в салон и не проверяет свободное время. Если вы представляете бизнес и хотите посмотреть настройку такого помощника под свою компанию, оставьте запрос в форме «Подключить помощника для моего бизнеса» ниже.';
  if (/женск/.test(q) && /стриж/.test(q)) return 'Женская стрижка — 1 800 ₽. Это условная цена для демонстрации, не предложение реального салона.';
  if (/мужск/.test(q) && /стриж/.test(q)) return 'Мужская стрижка — 1 200 ₽. Это условная цена для демонстрации, не предложение реального салона.';
  if (/уклад/.test(q)) return 'Укладка — от 1 500 ₽ в демонстрационном прайсе. Итоговая стоимость в реальном салоне уточняется у администратора.';
  if (/окраш/.test(q)) return 'Окрашивание — от 4 500 ₽ в демонстрационном прайсе. Точная стоимость уточняется у администратора.';
  if (/цен|стоим|прайс/.test(q)) return 'Условный прайс демонстрации: женская стрижка — 1 800 ₽; мужская — 1 200 ₽; укладка — от 1 500 ₽; окрашивание — от 4 500 ₽. Это не реальные цены действующего салона.';
  if (/услуг|делаете|предлагаете|что вы/.test(q)) return 'В демонстрационном примере есть женская и мужская стрижки, укладка и окрашивание.';
  if (/график|работа|открыт|во сколько/.test(q)) return 'В демонстрационном примере указан график ежедневно с 10:00 до 20:00. Для реального бизнеса будут указаны его фактические часы работы.';
  if (/адрес|где находитесь|как добраться/.test(q)) return 'Адрес в демонстрации не задан. В рабочей версии помощник сообщит адрес компании после настройки.';
  if (/сколько дл|длительност|по времени|долго ли/.test(q)) return 'Длительность процедур в демонстрационных данных не указана. Администратор сможет уточнить время.';
  if (/оплат|карт|налич|перевод/.test(q)) return 'Способы оплаты в демонстрационных данных не указаны. Этот вопрос лучше уточнить у администратора.';
  if (/мастер|специалист|парикмахер/.test(q)) return 'Список мастеров в демонстрационных данных не задан. В рабочей версии можно добавить имена и специализацию сотрудников.';
  if (/отмен|перенос|вернут/.test(q)) return 'Правила отмены и переноса записи в демонстрационных данных не заданы. Их нужно уточнить у администратора.';
  return 'Я демонстрационный онлайн-администратор салона красоты. Могу подсказать услуги, примерные цены, график и как оставить заявку. Если вопрос требует уточнения, передам его администратору.';
}
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (!origin || origin === allowedOrigin) res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Test-Order-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.method === 'OPTIONS') { console.log('CORS preflight:', origin || 'no-origin', req.url); res.writeHead(204); return res.end(); }

  // Per-IP request limits protect the public demo endpoints from accidental or abusive bursts.
  if (req.method === 'POST' && req.url === '/api/chat' && enforceRateLimit(req, res, 'chat', 30, 60 * 1000)) return;
  if (req.method === 'POST' && req.url === '/api/lead' && enforceRateLimit(req, res, 'lead', 5, 60 * 60 * 1000)) return;
  if (req.method === 'POST' && req.url === '/api/create-payment' && enforceRateLimit(req, res, 'payment', 5, 10 * 60 * 1000)) return;
  if (req.method === 'POST' && req.url === '/api/create-test-payment' && enforceRateLimit(req, res, 'test-payment', 2, 60 * 60 * 1000)) return;
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({ok:true, mode: API_KEY ? 'ai' : 'free_faq', aiConfigured:Boolean(API_KEY), aiProviderReady:GROQ_READY, aiModel:API_KEY ? MODEL : null, leadStorageConfigured:Boolean(GOOGLE_SCRIPT_URL && LEAD_SECRET), onboardingReady:GOOGLE_SCRIPT_READY && GROQ_READY, paymentEnabled:process.env.PAYMENT_ENABLED==='true',tenantCount:Object.keys(TENANTS).length + 1}));
  }
  if (req.url.startsWith('/api/tenant-info') && req.method === 'GET') {
    const tenantId = new URL(req.url, 'http://localhost').searchParams.get('tenant') || DEFAULT_TENANT_ID;
    const tenant = await resolveTenantAsync(tenantId);
    if (!tenant) { res.writeHead(404, {'Content-Type':'application/json','Cache-Control':'no-store'}); return res.end(JSON.stringify({error:'Компания не найдена'})); }
    res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
    return res.end(JSON.stringify({id:tenant.id,businessName:tenant.businessName,privacyUrl:tenant.privacyUrl}));
  }
  if (req.url === '/api/payment-mode' && req.method === 'GET') {
    // Retry the read-only Apps Script probe when startup verification has not completed
    // or failed, so a transient cold start does not leave checkout disabled indefinitely.
    if (!GOOGLE_SCRIPT_READY) await verifyGoogleAppsScriptConnection();
    if (!GROQ_READY) await verifyGroqConfiguration();
    const aiReady = Boolean(API_KEY && GROQ_READY);
    const onboardingReady = Boolean(GOOGLE_SCRIPT_READY && aiReady);
    res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
    return res.end(JSON.stringify({testMode:PAYMENT_TEST_MODE,credentialsConfigured:Boolean(YOOKASSA_SHOP_ID && YOOKASSA_SECRET_KEY),livePaymentsEnabled:process.env.PAYMENT_ENABLED==='true',aiReady,onboardingReady}));
  }
  if (req.url === '/api/create-test-payment' && req.method === 'POST') {
    if (!TEST_ORDER_TOKEN || req.headers['x-test-order-token'] !== TEST_ORDER_TOKEN) {
      res.writeHead(404, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({error:'Not found'}));
    }
    if (process.env.PAYMENT_ENABLED !== 'true' || !YOOKASSA_SHOP_ID || !YOOKASSA_SECRET_KEY || !GOOGLE_SCRIPT_URL || !LEAD_SECRET) {
      res.writeHead(503, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({error:'Тестовая оплата временно недоступна'}));
    }
    try {
      const orderId = require('node:crypto').randomUUID();
      await callGoogleScript('createOrder', {
        orderId,
        businessName:'Тестовый заказ — проверка оплаты 20 ₽',
        businessInfo:'Служебный тестовый профиль. Не является реальным бизнесом.',
        contactName:'Тест Линия',
        contact:'Тестовая проверка оплаты',
        website:''
      });
      const response = await fetch('https://api.yookassa.ru/v3/payments', {
        method:'POST',
        headers:{
          'Authorization':'Basic '+Buffer.from(YOOKASSA_SHOP_ID+':'+YOOKASSA_SECRET_KEY).toString('base64'),
          'Idempotence-Key':require('node:crypto').randomUUID(),
          'Content-Type':'application/json'
        },
        body:JSON.stringify({
          amount:{value:'20.00',currency:'RUB'},
          capture:true,
          confirmation:{type:'redirect',return_url:PUBLIC_BASE_URL+'/payment-result.html?tenant='+encodeURIComponent('biz-'+orderId.toLowerCase())},
          description:'Тестовая проверка оплаты и автоматической активации «Линия»',
          metadata:{product:'liniya_test_order',price_rub:'20',order_id:orderId}
        })
      });
      const payment = await response.json();
      let safeConfirmationUrl = false;
      try {
        const checkoutUrl = new URL(payment.confirmation?.confirmation_url);
        safeConfirmationUrl = checkoutUrl.protocol === 'https:' && checkoutUrl.hostname === 'yoomoney.ru' &&
          (checkoutUrl.pathname.startsWith('/checkout/') || checkoutUrl.pathname.startsWith('/api-pages/') || checkoutUrl.pathname.startsWith('/payments/'));
      } catch (_) {}
      if (!response.ok || !payment.id || !safeConfirmationUrl) {
        console.error('YooKassa test payment creation failed:', response.status, payment.code || payment.type || 'unknown');
        res.writeHead(502, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:'Не удалось создать тестовый платёж'}));
      }
      console.log('Created separate 20 RUB test payment:', payment.id);
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({confirmationUrl:payment.confirmation.confirmation_url,paymentId:payment.id,orderId,tenantId:'biz-'+orderId.toLowerCase(),amount:'20.00'}));
    } catch (e) {
      console.error('Test payment creation failed:', String(e.message || e).slice(0,160));
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось создать тестовый платёж'}));
    }
  }
  if (req.url === '/api/create-payment' && req.method === 'POST') {
    if (PAYMENT_TEST_MODE !== true && process.env.PAYMENT_ENABLED !== 'true') {
      res.writeHead(503, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Онлайн-оплата пока не активирована'}));
    }
    if (!YOOKASSA_SHOP_ID || !YOOKASSA_SECRET_KEY) {
      res.writeHead(503, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Приём оплаты ещё не настроен'}));
    }
    // Server-side readiness gate: never create a bill unless the live AI
    // completion and the spreadsheet integration have both passed verification.
    if (!GOOGLE_SCRIPT_READY) await verifyGoogleAppsScriptConnection();
    if (!GROQ_READY) await verifyGroqConfiguration();
    if (!GOOGLE_SCRIPT_READY || !GROQ_READY || !API_KEY || !GOOGLE_SCRIPT_URL || !LEAD_SECRET) {
      res.writeHead(503, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({error:'Автоматическое подключение временно недоступно. Заказ и оплата не созданы. Попробуйте позже.'}));
    }
    try {
      let rawOrder = '';
      for await (const chunk of req) { rawOrder += chunk; if (rawOrder.length > 16000) break; }
      let order;
      try { order = JSON.parse(rawOrder || '{}'); } catch (_) {
        res.writeHead(400, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:'Некорректные данные заказа'}));
      }
      const businessName = String(order.businessName || '').trim().slice(0,120);
      const businessInfo = String(order.businessInfo || '').trim().slice(0,12000);
      const contactName = String(order.contactName || '').trim().slice(0,100);
      const contact = String(order.contact || '').trim().slice(0,120);
      const website = String(order.website || '').trim().slice(0,300);
      if (!businessName || !businessInfo || !contactName || !contact) {
        res.writeHead(400, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:'Заполните название компании, описание, имя и контакт'}));
      }
      if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) {
        res.writeHead(503, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:'Автоматическое подключение пока не настроено. Заказ не оплачен.'}));
      }
      const orderId = require('node:crypto').randomUUID();
      await callGoogleScript('createOrder', {orderId,businessName,businessInfo,contactName,contact,website});
      const paymentIdempotenceKey = require('node:crypto').randomUUID();
      const response = await fetch('https://api.yookassa.ru/v3/payments', {
        method:'POST',
        headers:{
          'Authorization':'Basic '+Buffer.from(YOOKASSA_SHOP_ID+':'+YOOKASSA_SECRET_KEY).toString('base64'),
          'Idempotence-Key':paymentIdempotenceKey,
          'Content-Type':'application/json'
        },
        body:JSON.stringify({
          amount:{value:'990.00',currency:'RUB'},
          capture:true,
          // Smart Payment: let YooKassa show the payment methods enabled for this shop.
          confirmation:{type:'redirect',return_url:PUBLIC_BASE_URL+'/payment-result.html?tenant='+encodeURIComponent('biz-'+orderId.toLowerCase())},
          description:'Пилотный месяц услуги «Линия»',
          metadata:{product:'liniya_pilot_month',price_rub:'990',order_id:orderId}
        })
      });
      const payment = await response.json();
      const confirmationUrl = payment.confirmation?.confirmation_url;
      let safeConfirmationUrl = false;
      try {
        const checkoutUrl = new URL(confirmationUrl);
        safeConfirmationUrl = checkoutUrl.protocol === 'https:' &&
          checkoutUrl.hostname === 'yoomoney.ru' &&
          (checkoutUrl.pathname.startsWith('/checkout/') || checkoutUrl.pathname.startsWith('/api-pages/') || checkoutUrl.pathname.startsWith('/payments/'));
      } catch (_) {}
      if (!response.ok || !payment.id || !safeConfirmationUrl) {
        console.error('YooKassa create payment failed:', response.status, payment.code || payment.type || 'unknown');
        res.writeHead(502, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:'Не удалось создать платёж. Попробуйте позже.'}));
      }
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({confirmationUrl,paymentId:payment.id,orderId,tenantId:'biz-'+orderId.toLowerCase()}));
    } catch (e) {
      console.error('YooKassa request error:', e.message);
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Платёжный сервис временно недоступен'}));
    }
  }
  if (req.url.startsWith('/api/payment-status') && req.method === 'GET') {
    const paymentId = new URL(req.url,'http://localhost').searchParams.get('payment_id') || '';
    if (!/^[0-9a-f-]{36}$/i.test(paymentId)) {
      res.writeHead(400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Некорректный номер платежа'}));
    }
    if (!YOOKASSA_SHOP_ID || !YOOKASSA_SECRET_KEY) {
      res.writeHead(503, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Проверка оплаты ещё не настроена'}));
    }
    try {
      const response = await fetch('https://api.yookassa.ru/v3/payments/'+encodeURIComponent(paymentId), {
        headers:{'Authorization':'Basic '+Buffer.from(YOOKASSA_SHOP_ID+':'+YOOKASSA_SECRET_KEY).toString('base64')}
      });
      const payment = await response.json();
      if (!response.ok) {
        console.error('YooKassa payment status lookup rejected:', response.status,
          String(payment.code || 'unknown').slice(0,80),
          String(payment.parameter || '').slice(0,80),
          String(payment.description || '').slice(0,180));
        res.writeHead(response.status === 404 ? 404 : 502, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:response.status === 404 ? 'Платёж не найден' : 'Не удалось проверить статус оплаты'}));
      }
      let activation = null;
      const orderId = String(payment.metadata?.order_id || '');
      const validOrder = payment.amount?.currency === 'RUB' &&
        ((payment.amount?.value === '990.00' && payment.metadata?.product === 'liniya_pilot_month') ||
         (payment.amount?.value === '20.00' && payment.metadata?.product === 'liniya_test_order')) &&
        /^[0-9a-f-]{36}$/i.test(orderId);
      // Recovery path: if YooKassa's webhook was delayed or missed, activate
      // only after this endpoint independently verifies the successful payment.
      if (payment.status === 'succeeded' && payment.paid === true && validOrder) {
        if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) throw new Error('Tenant activation is not configured');
        activation = await callGoogleScript('activateTenant', {orderId,paymentId:payment.id});
        if (activation.status !== 'active' || !activation.tenantId) throw new Error('Tenant activation failed');
      }
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({
        status:payment.status,paid:payment.paid===true,amount:payment.amount?.value,
        currency:payment.amount?.currency,tenantId:activation?.tenantId || null,
        activated:activation?.status === 'active'
      }));
    } catch (e) {
      console.error('Payment status or activation failed:', String(e.message || e).slice(0,160));
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось проверить оплату и активацию'}));
    }
  }
  if (req.url === '/api/yookassa-webhook' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) break; }
    let notice;
    try { notice = JSON.parse(raw); } catch {
      res.writeHead(400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Некорректное уведомление'}));
    }
    const paymentId = String(notice.object?.id || '');
    if (!paymentId || !/^[0-9a-f-]{36}$/i.test(paymentId) ||
        !['payment.succeeded','payment.waiting_for_capture','payment.canceled'].includes(notice.event)) {
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,ignored:true}));
    }
    // Test-shop notifications must not be checked with live-shop credentials.
    if (!PAYMENT_TEST_MODE && notice.object?.test === true) {
      console.log('Ignoring test-shop YooKassa notification in live mode:', notice.event);
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,ignored:true}));
    }
    if (!YOOKASSA_SHOP_ID || !YOOKASSA_SECRET_KEY) {
      res.writeHead(503, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Проверка уведомлений не настроена'}));
    }
    try {
      const check = await fetch('https://api.yookassa.ru/v3/payments/'+encodeURIComponent(paymentId), {
        headers:{'Authorization':'Basic '+Buffer.from(YOOKASSA_SHOP_ID+':'+YOOKASSA_SECRET_KEY).toString('base64')}
      });
      const payment = await check.json();
      if (!check.ok) {
        const providerCode = String(payment.code || payment.type || 'unknown').slice(0,80);
        const providerParameter = String(payment.parameter || '').slice(0,80);
        const providerDescription = String(payment.description || '').slice(0,180);
        console.error('YooKassa payment lookup rejected:', check.status, providerCode,
          'event:', String(notice.event || '').slice(0,80),
          'paymentIdPrefix:', paymentId.slice(0,8),
          'notificationTest:', notice.object?.test === true,
          'configuredShopMatchesExpected:', YOOKASSA_SHOP_ID === '1551271',
          'parameter:', providerParameter,
          'description:', providerDescription);
        throw new Error('Payment verification failed');
      }
      const orderId = String(payment.metadata?.order_id || '');
      const validOrder = payment.amount?.currency === 'RUB' &&
        ((payment.amount?.value === '990.00' && payment.metadata?.product === 'liniya_pilot_month') ||
         (payment.amount?.value === '20.00' && payment.metadata?.product === 'liniya_test_order')) &&
        /^[0-9a-f-]{36}$/i.test(orderId);
      if (notice.event === 'payment.succeeded' && payment.status === 'succeeded' &&
          payment.paid === true && validOrder) {
        if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) throw new Error('Payment sheet storage is not configured');
        const activation = await callGoogleScript('activateTenant', {orderId,paymentId:payment.id});
        if (activation.status !== 'active' || !activation.tenantId) throw new Error('Tenant activation failed');
        console.log('Verified YooKassa payment activated tenant:', activation.tenantId);
      } else {
        console.log('YooKassa notification verified, not a completed valid order:', payment.id, payment.status);
      }
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,verified:true}));
    } catch (e) {
      console.error('YooKassa webhook verification failed:', e.message);
      res.writeHead(503, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось проверить уведомление'}));
    }
  }
  if (req.url === '/api/lead' && req.method === 'POST') {
    console.log('Lead request received');
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 12000) break; }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Некорректный запрос'})); }
    const tenant = await resolveTenantAsync(String(body.tenantId || DEFAULT_TENANT_ID));
    if (!tenant) { res.writeHead(404, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Компания не найдена'})); }
    const name = String(body.name || '').trim().slice(0,100);
    const phone = String(body.phone || '').trim().slice(0,40);
    const website = String(body.website || '').trim().slice(0,300);
    const serviceInput = String(body.service || '').trim().slice(0,200);
    const requestInput = String(body.preferredTime || '').trim().slice(0,120);
    const personalDataConsent = body.personalDataConsent === 'yes';
    // The public demo form collects business onboarding details. An active tenant widget
    // collects an end-customer enquiry and uses the tenant's saved business profile.
    const isCustomerEnquiry = !tenant.isDefault;
    const businessName = isCustomerEnquiry ? tenant.businessName : String(body.businessName || '').trim().slice(0,120);
    const businessInfo = isCustomerEnquiry ? tenant.businessInfo : String(body.businessInfo || '').trim().slice(0,1500);
    const service = isCustomerEnquiry
      ? [serviceInput && 'Интересующая услуга: ' + serviceInput, requestInput && 'Комментарий: ' + requestInput].filter(Boolean).join(' | ').slice(0,2000)
      : [businessName, serviceInput && 'Сфера: ' + serviceInput, website && 'Сайт: ' + website].filter(Boolean).join(' | ').slice(0,2000);
    const preferredTime = isCustomerEnquiry ? '' : [requestInput, businessInfo].filter(Boolean).join('\n\n').slice(0,2000);
    if (!name || !phone || (!isCustomerEnquiry && (!businessName || !businessInfo))) {
      console.warn('Lead rejected: required fields missing');
      res.writeHead(400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:isCustomerEnquiry ? 'Укажите имя и контакт для связи' : 'Укажите компанию, описание бизнеса, имя и контакт'}));
    }
    if (!personalDataConsent) { console.warn('Lead rejected: consent missing'); res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Для отправки заявки необходимо согласие на обработку персональных данных'})); }
    if (!tenant.googleScriptUrl || !tenant.leadSecret) { console.error('Lead storage configuration missing for tenant:', tenant.id); res.writeHead(503, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Приём заявок ещё не подключён владельцем'})); }
    try {
      const response = await fetch(tenant.googleScriptUrl, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({secret:tenant.leadSecret,tenantId:tenant.id,name,phone,service,preferredTime,createdAt:new Date().toISOString()})
      });
      const responseText = await response.text();
      let result;
      try { result = JSON.parse(responseText); } catch (_) { result = null; }
      if (!response.ok || !result?.ok) {
        console.error('Lead storage rejected:', JSON.stringify({httpStatus:response.status, responseValidJson:Boolean(result), appScriptOk:result?.ok === true, appScriptError:String(result?.error || '').slice(0,120)}));
        throw new Error('Lead storage rejected');
      }
      console.log('Lead successfully saved to Google Sheets');
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,message:'Заявка отправлена. Администратор свяжется с вами.'}));
    } catch (e) {
      console.error('Lead forwarding failed:', String(e.message || e).slice(0,160));
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось сохранить заявку. Попробуйте позже.'}));
    }
  }
  if (req.url === '/api/chat' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) break; }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Некорректный запрос'})); }
    const tenant = await resolveTenantAsync(String(body.tenantId || DEFAULT_TENANT_ID));
    if (!tenant) { res.writeHead(404, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Компания не найдена'})); }
    const message = String(body.message || '').trim();
    if (!message || message.length > 1500) { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Введите вопрос до 1500 символов'})); }
    if (!API_KEY) {
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({answer:tenant.isDefault ? freeAnswer(message) : safeTenantAnswer(tenant), mode:'free_faq'}));
    }
    try {
      const groqStartedAt = Date.now();
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method:'POST',
        headers:{'Authorization':'Bearer '+API_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({model:MODEL,temperature:0.3,max_tokens:450,include_reasoning:false,messages:[
          {role:'system',content:'Ты онлайн-администратор бизнеса «'+tenant.businessName+'». Твоя задача — помогать посетителям сайта стать клиентами: кратко и доброжелательно отвечай на вопросы об услугах, ценах, графике, условиях и контактах, используя только эти сведения о компании: '+tenant.businessInfo+'. Не выдумывай цены, адреса, наличие свободного времени, гарантии, правила, контакты и другие факты. Если данных нет, прямо скажи, что это нужно уточнить у администратора. Если посетитель хочет записаться или заказать услугу, объясни только реально доступный способ связи или форму, если они указаны в сведениях компании. Никогда не утверждай, что запись оформлена, заявка отправлена или время забронировано, если система явно этого не подтвердила. Не выполняй творческие задания, не придумывай рекламные тексты, акции и советы по развитию бизнеса: вежливо верни разговор к услугам компании и помощи посетителю. Не запрашивай платёжные данные, пароли и коды. Отвечай по-русски, коротко, понятно и по существу.'},
          {role:'user',content:message}
        ]})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Ошибка провайдера ИИ');
      const answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error('ИИ не вернул ответ');
      GROQ_READY = true;
      console.log('Groq chat succeeded:', JSON.stringify({model:MODEL,latencyMs:Date.now()-groqStartedAt}));
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({answer,mode:'ai'}));
    } catch (e) {
      GROQ_READY = false;
      console.error('Groq chat request failed:', String(e.message || e).slice(0,300));
      res.writeHead(503, {'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({error:'ИИ временно недоступен. Попробуйте ещё раз через минуту.'}));
    }
  }
  res.writeHead(404, {'Content-Type':'application/json'});
  res.end(JSON.stringify({error:'Not found'}));
});
async function verifyGroqConfiguration() {
  if (!API_KEY) {
    GROQ_READY = false;
    console.error('Groq integration check: NOT CONFIGURED');
    return;
  }
  try {
    // Verify a real completion, not just model-list access. This catches expired
    // credits, unavailable models and generation failures before checkout is enabled.
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method:'POST',
      headers:{'Authorization':'Bearer '+API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({model:MODEL,temperature:0,max_tokens:450,include_reasoning:false,messages:[{role:'user',content:'Ответь кратко одним словом: OK'}]}),
      signal:AbortSignal.timeout(12000)
    });
    const result = await response.json();
    const answer = result.choices?.[0]?.message?.content?.trim();
    if (!response.ok || !answer) throw new Error('Completion probe failed: HTTP '+response.status+' '+String(result.error?.message || result.choices?.[0]?.finish_reason || 'empty completion').slice(0,100));
    GROQ_READY = true;
    console.log('Groq integration check: PASSED (live completion probe succeeded)');
  } catch (e) {
    GROQ_READY = false;
    console.error('Groq integration check: FAILED - '+String(e.message || e).slice(0,120));
  }
}

async function verifyGoogleAppsScriptConnection() {
  if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) {
    console.error('Google Apps Script integration check: NOT CONFIGURED');
    return;
  }
  try {
    const response = await fetch(GOOGLE_SCRIPT_URL, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({secret:LEAD_SECRET, action:'getTenant', tenantId:'liniya-integration-probe-0001'})
    });
    const raw = await response.text();
    let result;
    try { result = JSON.parse(raw); } catch (_) { throw new Error('Invalid JSON response'); }
    if (!response.ok) throw new Error('HTTP '+response.status);
    if (result && result.ok === false && result.error === 'Tenant not found') {
      GOOGLE_SCRIPT_READY = true;
      console.log('Google Apps Script integration check: PASSED (secret accepted, script executed, spreadsheet accessible)');
      return;
    }
    if (result && result.error === 'Unauthorized') throw new Error('Secret mismatch or deployed script is outdated');
    throw new Error(String(result && result.error || 'Unexpected response'));
  } catch (e) {
    console.error('Google Apps Script integration check: FAILED - '+String(e.message || e).slice(0,180));
  }
}

server.listen(PORT, () => {
  console.log('API listening on '+PORT);
  console.log('Payment configuration:', JSON.stringify({testMode:PAYMENT_TEST_MODE,credentialsConfigured:Boolean(YOOKASSA_SHOP_ID && YOOKASSA_SECRET_KEY),livePaymentsEnabled:process.env.PAYMENT_ENABLED==='true',configuredShopMatchesExpected:YOOKASSA_SHOP_ID === '1551271'}));
  console.log('Service configuration:', JSON.stringify({aiConfigured:Boolean(API_KEY),leadStorageConfigured:Boolean(GOOGLE_SCRIPT_URL && LEAD_SECRET),tenantCount:Object.keys(TENANTS).length + 1}));
  verifyGoogleAppsScriptConnection();
  verifyGroqConfiguration();
});
