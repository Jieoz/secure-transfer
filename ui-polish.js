/* ui-polish.js — 纯前端体验增强, 不改 app.js 业务逻辑. 全部防御式 null 检查. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function fit() {
    var app = $('app');
    if (!app) return;
    var top = app.getBoundingClientRect().top;
    app.style.height = Math.max(320, window.innerHeight - top) + 'px';
  }
  fit();
  window.addEventListener('resize', fit);
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* --- 修复2: textarea 自适应高度 (单行 -> 多行, 上限由 CSS max-height 控制) --- */
  var ta = $('messageInput');
  if (ta) {
    var grow = function () { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };
    ta.addEventListener('input', grow);
    setTimeout(grow, 0);
    // 发送后高度复位 (app.js 清空 value 后无 input 事件, 这里兜底)
    var resetSoon = function () { setTimeout(grow, 0); };
    var sb = $('sendBtn');
    if (sb) sb.addEventListener('click', resetSoon);
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) resetSoon();
    });
  }

  /* --- 修复7: toast 反馈, 暴露 window.uiToast(msg, type) --- */
  var host = document.createElement('div');
  host.className = 'toast-host';
  document.body.appendChild(host);
  window.uiToast = function (msg, type) {
    var t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = msg;
    host.appendChild(t);
    requestAnimationFrame(function () { t.classList.add('show'); });
    setTimeout(function () {
      t.classList.remove('show');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, reduce ? 0 : 220);
    }, 2000);
  };
  // 复制房间链接给反馈
  var copyBtn = $('copyRoomBtn');

  /* --- 修复5: 发送 loading 态 (瞬时视觉, 消息进 DOM 即解除) --- */
  var sendBtn = $('sendBtn'), list = $('historyList');
  if (sendBtn && list) {
    sendBtn.addEventListener('click', function () {
      if (ta && !ta.value.trim()) return;
      sendBtn.classList.add('is-loading');
    });
    var clear = function () { sendBtn.classList.remove('is-loading'); };
    new MutationObserver(clear).observe(list, { childList: true });
    setTimeout(clear, 4000); // 失败兜底, 不会卡死按钮
  }

  /* --- 修复6: 回到底部按钮 --- */
  var panel = document.querySelector('.history-panel');
  if (list && panel) {
    var btn = document.createElement('button');
    btn.className = 'scroll-bottom-btn';
    btn.type = 'button';
    btn.title = '回到最新';
    btn.setAttribute('aria-label', '回到最新消息');
    btn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor"><path d="M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z"/></svg>';
    panel.appendChild(btn);
    var nearBottom = function () { return list.scrollHeight - list.scrollTop - list.clientHeight < 80; };
    var toggle = function () { btn.classList.toggle('show', !nearBottom()); };
    list.addEventListener('scroll', toggle);
    btn.addEventListener('click', function () {
      list.scrollTo({ top: list.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
    });
    // 新消息到达: 若用户在底部则自动跟随
    new MutationObserver(function () {
      if (nearBottom()) list.scrollTop = list.scrollHeight; else toggle();
    }).observe(list, { childList: true });
  }
})();
