(function(){
  if(window.LiniyaWidgetLoaded)return;window.LiniyaWidgetLoaded=true;
  var base='https://liniya-ai-api.onrender.com';
  var frontend='https://business-ai-assistant-ujae.onrender.com';
  var embedScript=document.currentScript;
  var tenant=embedScript&&embedScript.getAttribute('data-tenant')||'demo';
  if(!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(tenant))tenant='demo';
  var button=document.createElement('button');
  button.type='button';button.textContent='Задать вопрос';
  button.setAttribute('aria-label','Открыть онлайн-помощника');
  button.style.cssText='position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;border-radius:28px;padding:14px 20px;background:#1f7558;color:#fff;font:600 15px system-ui;box-shadow:0 5px 22px #0003;cursor:pointer';
  var frame=document.createElement('iframe');
  frame.title='Онлайн-помощник';frame.src=frontend+'/widget.html?tenant='+encodeURIComponent(tenant);
  frame.style.cssText='display:none;position:fixed;right:20px;bottom:82px;width:min(370px,calc(100vw - 24px));height:min(560px,calc(100vh - 110px));z-index:2147482999;border:1px solid #dce5de;border-radius:16px;background:#fff;box-shadow:0 8px 34px #0003';
  frame.setAttribute('allow','clipboard-write');
  button.addEventListener('click',function(){var open=frame.style.display==='block';frame.style.display=open?'none':'block';button.textContent=open?'Задать вопрос':'Закрыть';});
  document.body.appendChild(frame);document.body.appendChild(button);
})();