const SECRET = 'ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_ДЛИННУЮ_СТРОКУ_И_ТАКУЮ_ЖЕ_УКАЖИТЕ_В_RENDER_LEAD_SECRET';
const SHEET_NAME = 'Заявки';
const SHEET_ID = '1-ZTrxroj8yx41aFcQtl1uHur7t8MVGYCY6l7ZLbQ4Z4';

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents || '{}');
    if (!SECRET || SECRET.startsWith('ЗАМЕНИТЕ_') || data.secret !== SECRET) {
      return json({ok:false, error:'Unauthorized'});
    }
    const ss = SpreadsheetApp.openById(SHEET_ID);
    let sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAME);
      sheet.appendRow(['Дата','Имя','Телефон','Услуга','Удобное время']);
    }
    sheet.appendRow([
      new Date(),
      safe(data.name),
      safe(data.phone),
      safe(data.service),
      safe(data.preferredTime)
    ]);
    return json({ok:true});
  } catch (err) {
    return json({ok:false, error:'Save failed'});
  }
}

function safe(value) {
  const text = String(value || '').slice(0,500);
  return /^[=+@\\-]/.test(text) ? "'" + text : text;
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}