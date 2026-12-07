// Google Apps Script для «Линии»: заявки и автоматизация подключения компаний.
// После вставки укажите тот же секрет, что и LEAD_SECRET в Render,
// затем разверните как веб-приложение с доступом «Все».
const SECRET = PropertiesService.getScriptProperties().getProperty('LEAD_SECRET') || '';
const SHEET_ID = PropertiesService.getScriptProperties().getProperty('SHEET_ID') || '';
const LEADS_SHEET = 'Заявки';
const ORDERS_SHEET = 'Заказы';
const COMPANIES_SHEET = 'Компании';

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!SECRET || SECRET.startsWith('ЗАМЕНИТЕ_') || data.secret !== SECRET) {
      return json({ ok: false, error: 'Unauthorized' });
    }
    if (!SHEET_ID) return json({ ok: false, error: 'Storage is not configured' });
    lock.waitLock(10000);
    try {
      const ss = SpreadsheetApp.openById(SHEET_ID);
      const action = String(data.action || 'saveLead');
      if (action === 'saveLead') return saveLead(ss, data);
      if (action === 'createOrder') return createOrder(ss, data);
      if (action === 'activateTenant') return activateTenant(ss, data);
      if (action === 'getTenant') return getTenant(ss, data);
      return json({ ok: false, error: 'Unknown action' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: 'Request failed' });
  }
}

function saveLead(ss, data) {
  const tenantId = String(data.tenantId || 'demo');
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(tenantId)) return json({ ok:false, error:'Invalid tenantId' });
  const sheetName = tenantId === 'demo' ? LEADS_SHEET : (LEADS_SHEET + '_' + tenantId);
  const sheet = getSheet(ss, sheetName, ['Дата', 'Имя', 'Телефон / контакт', 'Сфера / услуга', 'Запрос']);
  const createdAt = data.createdAt || new Date().toISOString();
  const name = safeCell(data.name);
  const phone = safeCell(data.phone);
  const service = safeCell(data.service);
  const preferredTime = safeCell(data.preferredTime);
  sheet.appendRow([safeCell(createdAt), name, phone, service, preferredTime]);

  // Best-effort notification to the Google account that owns this Apps Script deployment.
  let notificationSent = false;
  let notificationError = '';
  try {
    const adminEmail = Session.getEffectiveUser().getEmail();
    if (adminEmail) {
      MailApp.sendEmail({
        to: adminEmail,
        subject: 'Новая заявка — Линия (' + tenantId + ')',
        body: 'Получена новая заявка.\n\nКомпания: ' + tenantId +
          '\nДата: ' + createdAt + '\nИмя: ' + String(data.name || '') +
          '\nКонтакт: ' + String(data.phone || '') +
          '\nУслуга: ' + String(data.service || '') +
          '\nКомментарий: ' + String(data.preferredTime || '') +
          '\n\nЗаявка сохранена в таблице: ' + sheetName
      });
      notificationSent = true;
    } else {
      notificationError = 'Owner email unavailable';
    }
  } catch (mailError) {
    notificationError = String(mailError && mailError.message || mailError).slice(0,160);
    console.warn('Lead email notification failed: ' + notificationError);
  }
  return json({ ok: true, tenantId:tenantId, sheet:sheetName,
    notificationSent:notificationSent, notificationError:notificationError });
}

function createOrder(ss, data) {
  const orderId = String(data.orderId || '');
  if (!/^[a-z0-9-]{12,80}$/i.test(orderId)) return json({ ok: false, error: 'Invalid orderId' });
  const required = ['businessName', 'businessInfo', 'contactName', 'contact'];
  for (let i = 0; i < required.length; i++) {
    if (!String(data[required[i]] || '').trim()) return json({ ok: false, error: 'Missing ' + required[i] });
  }
  const sheet = getSheet(ss, ORDERS_SHEET, [
    'Дата', 'Заказ', 'Статус', 'Компания', 'Контактное лицо', 'Контакт',
    'Описание бизнеса', 'Ссылка на сайт', 'Платёж', 'Tenant ID'
  ]);
  if (findRow(sheet, 2, orderId)) return json({ ok: true, orderId: orderId, existing: true });
  sheet.appendRow([
    new Date().toISOString(), safeCell(orderId), 'Ожидает оплаты',
    safeCell(data.businessName), safeCell(data.contactName), safeCell(data.contact),
    safeCell(data.businessInfo), safeCell(data.website), '', ''
  ]);
  return json({ ok: true, orderId: orderId, status: 'pending' });
}

function activateTenant(ss, data) {
  const orderId = String(data.orderId || '');
  const paymentId = String(data.paymentId || '');
  if (!orderId || !paymentId) return json({ ok: false, error: 'Missing order or payment' });
  const orders = getSheet(ss, ORDERS_SHEET, [
    'Дата', 'Заказ', 'Статус', 'Компания', 'Контактное лицо', 'Контакт',
    'Описание бизнеса', 'Ссылка на сайт', 'Платёж', 'Tenant ID'
  ]);
  const row = findRow(orders, 2, orderId);
  if (!row) return json({ ok: false, error: 'Order not found' });
  const currentStatus = String(orders.getRange(row, 3).getValue());
  if (currentStatus === 'Активирован') {
    return json({ ok: true, status: 'active', tenantId: String(orders.getRange(row, 10).getValue()) });
  }
  const tenantId = 'biz-' + orderId.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 48);
  const companies = getSheet(ss, COMPANIES_SHEET, [
    'Дата активации', 'Tenant ID', 'Статус', 'Компания', 'Контактное лицо',
    'Контакт', 'Описание бизнеса', 'Сайт', 'Платёж'
  ]);
  if (!findRow(companies, 2, tenantId)) {
    companies.appendRow([
      new Date().toISOString(), safeCell(tenantId), 'Активен',
      orders.getRange(row, 4).getValue(), orders.getRange(row, 5).getValue(),
      orders.getRange(row, 6).getValue(), orders.getRange(row, 7).getValue(),
      orders.getRange(row, 8).getValue(), safeCell(paymentId)
    ]);
  }
  orders.getRange(row, 3).setValue('Активирован');
  orders.getRange(row, 9).setValue(safeCell(paymentId));
  orders.getRange(row, 10).setValue(safeCell(tenantId));
  return json({ ok: true, status: 'active', tenantId: tenantId });
}

function getTenant(ss, data) {
  const tenantId = String(data.tenantId || '');
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(tenantId)) return json({ ok: false, error: 'Invalid tenantId' });
  const sheet = getSheet(ss, COMPANIES_SHEET, [
    'Дата активации', 'Tenant ID', 'Статус', 'Компания', 'Контактное лицо',
    'Контакт', 'Описание бизнеса', 'Сайт', 'Платёж'
  ]);
  const row = findRow(sheet, 2, tenantId);
  if (!row || String(sheet.getRange(row, 3).getValue()) !== 'Активен') return json({ ok: false, error: 'Tenant not found' });
  return json({
    ok: true, tenant: {
      id: tenantId,
      businessName: String(sheet.getRange(row, 4).getValue()),
      businessInfo: String(sheet.getRange(row, 7).getValue()),
      website: String(sheet.getRange(row, 8).getValue()),
      status: 'active'
    }
  });
}

function getSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function findRow(sheet, column, value) {
  if (sheet.getLastRow() < 2) return 0;
  const found = sheet.getRange(2, column, sheet.getLastRow() - 1, 1)
    .createTextFinder(String(value)).matchEntireCell(true).findNext();
  return found ? found.getRow() : 0;
}

function safeCell(value) {
  const valueText = String(value == null ? '' : value).slice(0, 2000);
  return /^[\\s\\u0000-\\u001f]*[=+@\\-]/.test(valueText) ? "'" + valueText : valueText;
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
