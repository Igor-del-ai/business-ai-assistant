const http = require('node:http');
const PORT = process.env.PORT || 10000;
const API_KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Студия Линия';
const BUSINESS_INFO = process.env.BUSINESS_INFO || 'Демонстрационный пример вымышленной студии красоты. Услуги: женская стрижка — 1 800 ₽; мужская стрижка — 1 200 ₽; укладка — от 1 500 ₽; окрашивание — от 4 500 ₽. Адрес: не задан. График: ежедневно с 10:00 до 20:00. Запись предварительная, свободное время уточняет администратор.';
const GOOGLE_SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL || '';
const LEAD_SECRET = process.env.LEAD_SECRET || '';
const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';

function freeAnswer(message) {
  const q = message.toLowerCase();
  if (/привет|здравств|добрый день|добрый вечер/.test(q)) return 'Здравствуйте! Это демонстрационный помощник вымышленной студии красоты «Линия». Подскажу по услугам, ценам и графику.';
  if (/цен|стоим|сколько|прайс/.test(q)) return 'В демонстрационном прайсе: женская стрижка — 1 800 ₽; мужская — 1 200 ₽; укладка — от 1 500 ₽; окрашивание — от 4 500 ₽. Это примерные данные вымышленной студии.';
  if (/женск/.test(q)) return 'Женская стрижка — 1 800 ₽ (демонстрационная цена).';
  if (/мужск/.test(q)) return 'Мужская стрижка — 1 200 ₽ (демонстрационная цена).';
  if (/уклад/.test(q)) return 'Укладка — от 1 500 ₽ (демонстрационная цена).';
  if (/окраш/.test(q)) return 'Окрашивание — от 4 500 ₽ (демонстрационная цена).';
  if (/услуг|делаете|предлагаете|что вы/.test(q)) return 'В демонстрационном примере доступны женская и мужская стрижки, укладка и окрашивание.';
  if (/график|работа|открыт|время/.test(q)) return 'В демонстрационном примере студия работает ежедневно с 10:00 до 20:00.';
  if (/адрес|где находитесь|как добраться/.test(q)) return 'Точный адрес в демонстрации не задан. В реальном проекте здесь будет указан адрес компании владельцем.';
  if (/запис|заявк|заказать|связаться|свободн/.test(q)) return 'Для записи нужно оставить заявку в форме на сайте. Администратор уточнит свободное время. В этой демонстрации заявки используются для проверки работы формы.';
  return 'Я демонстрационный администратор студии красоты «Линия». Могу рассказать об услугах, ценах, графике и записи. Какой у вас вопрос?';
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({ok:true, mode: API_KEY ? 'ai' : 'free_faq'}));
  }
  if (req.url === '/api/lead' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 12000) break; }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Некорректный запрос'})); }
    const name = String(body.name || '').trim().slice(0,100);
    const phone = String(body.phone || '').trim().slice(0,40);
    const service = String(body.service || '').trim().slice(0,200);
    const preferredTime = String(body.preferredTime || '').trim().slice(0,120);
    if (!name || !phone) { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Укажите имя и телефон'})); }
    if (!GOOGLE_SCRIPT_URL || !LEAD_SECRET) { res.writeHead(503, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Приём заявок ещё не подключён владельцем'})); }
    try {
      const response = await fetch(GOOGLE_SCRIPT_URL, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({secret:LEAD_SECRET,name,phone,service,preferredTime,createdAt:new Date().toISOString()})
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error('Lead storage failed');
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({ok:true,message:'Заявка отправлена. Администратор свяжется с вами.'}));
    } catch (e) {
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось сохранить заявку. Попробуйте позже.'}));
    }
  }
  if (req.url === '/api/chat' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) break; }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Некорректный запрос'})); }
    const message = String(body.message || '').trim();
    if (!message || message.length > 1500) { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Введите вопрос до 1500 символов'})); }
    if (!API_KEY) {
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({answer:freeAnswer(message), mode:'free_faq'}));
    }
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method:'POST',
        headers:{'Authorization':'Bearer '+API_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({model:MODEL,temperature:0.3,max_tokens:450,messages:[
          {role:'system',content:'Ты вежливый администратор бизнеса «'+BUSINESS_NAME+'». Отвечай только на основе этих сведений: '+BUSINESS_INFO+'. Не выдумывай цены, адреса, наличие свободного времени, гарантии или условия. Если данных нет, честно скажи, что уточнишь у администратора. Не запрашивай платёжные данные, пароли и коды. Пиши по-русски кратко.'},
          {role:'user',content:message}
        ]})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Ошибка провайдера ИИ');
      const answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error('ИИ не вернул ответ');
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({answer,mode:'ai'}));
    } catch (e) {
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось получить ответ ИИ. Попробуйте позже.'}));
    }
  }
  res.writeHead(404, {'Content-Type':'application/json'});
  res.end(JSON.stringify({error:'Not found'}));
});
server.listen(PORT, '0.0.0.0', () => console.log('API listening on '+PORT));
