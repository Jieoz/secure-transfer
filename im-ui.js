/* im-ui.js — IM 风格交互骨架: 注入抽屉开关按钮 + 遮罩, 不改 app.js */
(function () {
  function init() {
    var body = document.body;
    if (!body || !body.classList.contains('im')) return;
    var actions = document.querySelector('.header-actions');
    var sidebar = document.querySelector('.sidebar, .upload-panel-wrapper');
    if (!actions || !sidebar || document.querySelector('.im-drawer-toggle')) return;

    // 会话标题就是房间输入本身：首屏从 URL room 填入，保留 app.js 的原有 hook
    var roomInput = document.getElementById('roomIdInput');
    if (roomInput && !roomInput.value) {
      try { roomInput.value = (new URLSearchParams(location.search).get('room') || '临时房间').trim(); } catch (_) {}
    }

    // 抽屉触发按钮 (放在顶栏动作区最前)
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn-secondary im-drawer-toggle';
    toggle.title = '文件与在线客户端';
    toggle.setAttribute('aria-label', '打开文件与客户端面板');
    toggle.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor"><path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/></svg>';
    // 附件入口落在底部输入区(.button-container)最前，符合移动 IM 直觉；无底部区时回退顶部
    var btnRow = document.querySelector('.composer .button-container');
    if (btnRow) btnRow.insertBefore(toggle, btnRow.firstChild);
    else actions.insertBefore(toggle, actions.firstChild);

    // 遮罩
    var scrim = document.createElement('div');
    scrim.className = 'im-drawer-scrim';
    body.appendChild(scrim);

    // 抽屉内关闭按钮
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'im-drawer-close';
    close.setAttribute('aria-label', '关闭面板');
    close.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z"/></svg>';
    sidebar.insertBefore(close, sidebar.firstChild);

    function open() { body.classList.add('drawer-open'); }
    function shut() { body.classList.remove('drawer-open'); }
    toggle.addEventListener('click', function () {
      body.classList.toggle('drawer-open');
    });
    scrim.addEventListener('click', shut);
    close.addEventListener('click', shut);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') shut();
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
