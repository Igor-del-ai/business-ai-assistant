const http = require('node:http');
const PORT = process.env.PORT || 10000;
const API_KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Студия Линия';
const BUSINESS_INFO = process.env.BUSINESS_INFO || 'Добавьте услуги, цены, адрес, график работы и правила записи в переменную BUSINESS_INFO в настройках сервиса. Пока это демонстрационный профиль, не используйте его для реальных клиентов.';
const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, {'Content-Type':'application/json'}); return res.end(JSON.stringify({ok:true, aiConfigured:Boolean(API_KEY)}));
  }
  if (req.url === '/api/chat' && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) break; }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400); return res.end(JSON.stringify({error:'Некорректный запрос'})); }
    const message = String(body.message || '').trim();
    if (!message || message.length > 1500) { res.writeHead(400, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'Введите вопрос до 1500 символов'})); }
    if (!API_KEY) { res.writeHead(503, {'Content-Type':'application/json'}); return res.end(JSON.stringify({error:'ИИ ещё не подключён: владелец должен добавить API-ключ в защищённые переменные сервера.'})); }
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method:'POST',
        headers:{'Authorization':'Bearer '+API_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({
          model:MODEL, temperature:0.3, max_tokens:450,
          messages:[
            {role:'system',content:'Ты вежливый администратор бизнеса «'+BUSINESS_NAME+'». Отвечай только на основе этих сведений: '+BUSINESS_INFO+'. Не выдумывай цены, адреса, наличие свободного времени, гарантии или условия. Если данных нет, честно скажи, что уточнишь у администратора. Не запрашивай платёжные данные, пароли и коды. Пиши по-русски кратко.'},
            {role:'user',content:message}
          ]
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Ошибка провайдера ИИ');
      const answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error('ИИ не вернул ответ');
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({answer}));
    } catch (e) {
      res.writeHead(502, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось получить ответ ИИ. Попробуйте позже.'}));
    }
  }
  res.writeHead(404, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Not found'}));
});
server.listen(PORT, '0.0.0.0', () => console.log('API listening on '+PORT));
