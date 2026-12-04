// Google Apps Script для записи заявок в Google Таблицу.
// Перед публикацией замените SECRET на длинную случайную строку.
// Эту же строку нужно будет указать в Render как LEAD_SECRET.
const SECRET = 'ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_ДЛИННУЮ_СТРОКУ_И_ТАКУЮ_ЖЕ_УКАЖИТЕ_В_RENDER_LEAD_SECRET';
const SHEET_ID = '1-ZTrxroj8yx41aFcQtl1uHur7t8MVGYCY6l7ZLbQ4Z4';
const SHEET_NAME = 'Заявки';

function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!SECRET || SECRET.startsWith('ЗАМЕНИТЕ_') || data.secret !== SECRET) {
      return json({ ok: false, error: 'Unauthorized' });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const ss = SpreadsheetApp.openById(SHEET_ID);
      let sheet = ss.getSheetByName(SHEET_NAME);
      if (!sheet) {
        sheet = ss.insertSheet(SHEET_NAME);
        sheet.appendRow(['Дата', 'Имя', 'Телефон / контакт', 'Сфера / услуга', 'Запрос']);
        sheet.setFrozenRows(1);
      }
      sheet.appendRow([
        safeCell(data.createdAt || new Date().toISOString()),
        safeCell(data.name),
        safeCell(data.phone),
        safeCell(data.service),
        safeCell(data.preferredTime)
      ]);
    } finally {
      lock.releaseLock();
    }
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: 'Save failed' });
  }
}

function safeCell(value) {
  const valueText = String(value == null ? '' : value).slice(0, 500);
  return /^[=+@\\-]/.test(valueText) ? "'" + valueText : valueText;
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
