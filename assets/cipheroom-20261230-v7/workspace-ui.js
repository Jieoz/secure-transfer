/* Presentation glue only. app.js owns data, crypto and primary actions. */
(function () {
  'use strict';
  function init() {
    const $ = id => document.getElementById(id);
    const getApp = () => typeof app !== 'undefined' ? app : null;
    const list = $('historyList'), input = $('messageInput');
    const mobile = matchMedia('(max-width: 850px)');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const more = $('moreMenu'), moreBtn = $('moreMenuBtn');
    const tools = $('roomTools'), toolsBtn = $('roomToolsBtn');
    let drawerOpen = false, modalOpen = false, modalReturn = null;
    let drawerReturn = null;
    const focusable = el => [...el.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select,summary,[tabindex="0"]')].filter(n => !n.closest('[inert]') && n.getClientRects().length);
    function trap(e, box) {
      if (e.key !== 'Tab') return;
      const nodes = focusable(box), first = nodes[0], last = nodes[nodes.length - 1];
      if (!first) { e.preventDefault(); box.focus(); return; }
      if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
    function setMore(open, focus) {
      more.style.display = open ? 'block' : 'none';
      moreBtn.setAttribute('aria-expanded', String(open));
      if (focus) (open ? focusable(more)[0] : moreBtn)?.focus();
    }
    moreBtn.addEventListener('click', () => setMore(more.style.display === 'none', true));
    more.addEventListener('click', e => {
      if (e.target.closest('button')) setMore(false, true);
    });
    document.addEventListener('click', e => { if (!e.target.closest('.more-wrap')) setMore(false, false); });
    function setDrawer(open, restore) {
      drawerOpen = Boolean(open && mobile.matches);
      if (drawerOpen) { drawerReturn = document.activeElement; setMore(false, false); }
      document.body.classList.toggle('drawer-open', drawerOpen);
      toolsBtn.setAttribute('aria-expanded', String(drawerOpen));
      $('toolsScrim').hidden = !drawerOpen;
      tools.inert = mobile.matches && !drawerOpen;
      $('historyPanel').inert = drawerOpen;
      document.querySelector('.header').inert = drawerOpen;
      if (drawerOpen) {
        tools.setAttribute('role', 'dialog'); tools.setAttribute('aria-modal', 'true');
        $('closeToolsBtn').focus();
      } else {
        tools.setAttribute('role', 'complementary'); tools.removeAttribute('aria-modal');
        if (restore && drawerReturn?.isConnected) drawerReturn.focus();
      }
    }
    toolsBtn.addEventListener('click', () => setDrawer(true, false));
    $('closeToolsBtn').addEventListener('click', () => setDrawer(false, true));
    $('toolsScrim').addEventListener('click', () => setDrawer(false, true));
    mobile.addEventListener('change', () => setDrawer(false, true));
    setDrawer(false, false);
    const modal = $('modal');
    function syncModal() {
      const open = modal.style.display !== 'none';
      if (open === modalOpen) return;
      modalOpen = open;
      if (open) {
        modalReturn = document.activeElement;
        if (drawerOpen) setDrawer(false, false);
        setMore(false, false);
        $('app').inert = true;
        (focusable(modal)[0] || modal.querySelector('.modal-content')).focus();
      } else {
        $('app').inert = false;
        if (modalReturn?.isConnected && !modalReturn.closest('[inert]') && modalReturn.getClientRects().length) modalReturn.focus();
        else moreBtn.focus();
      }
    }
    new MutationObserver(syncModal).observe(modal, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('keydown', e => {
      if (modalOpen) { if (e.key === 'Escape') { e.preventDefault(); getApp()?.closeModal(); } else trap(e, modal); return; }
      if (drawerOpen) { if (e.key === 'Escape') { e.preventDefault(); setDrawer(false, true); } else trap(e, tools); return; }
      if (more.style.display !== 'none') {
        if (e.key === 'Escape') { e.preventDefault(); setMore(false, true); }
        else if (e.key === 'Tab') setMore(false, false);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); const nodes = focusable(more), i = nodes.indexOf(document.activeElement);
          nodes[(i + (e.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length]?.focus();
        }
      }
      // Enter / Ctrl+Enter are deliberately left to app.js (one send path).
    });
    function grow() {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, mobile.matches ? 116 : 140) + 'px';
    }
    input.addEventListener('input', grow);
    input.addEventListener('focus', grow);
    $('pasteBtn').addEventListener('click', async () => { await getApp()?.pasteFromClipboard(); grow(); });
    document.querySelectorAll('[data-add-files]').forEach(button => button.addEventListener('click', () => $('uploadArea').click()));
    document.querySelectorAll('[data-copy-room]').forEach(button => button.addEventListener('click', () => $('copyRoomBtn').click()));
    // Same canonical link as app.copyRoomLink; no fragment or internal state.
    function roomLink() {
      const room = getApp()?.currentRoom;
      return room ? `${location.origin}${location.pathname}?room=${encodeURIComponent(room)}` : null;
    }
    function showShare(link) {
      const instance = getApp();
      if (!instance || !link) return;
      instance.showModal('分享房间', '<div class="share-room"><p>用另一台设备扫码，或复制链接打开同一房间。</p><div id="roomQr" class="room-qr"></div><label for="shareRoomLink">房间链接</label><input id="shareRoomLink" name="share-link" readonly autocomplete="off" spellcheck="false"><button id="shareCopyBtn" class="btn btn-primary" type="button">复制房间链接</button><p class="share-note">仅向你信任的人分享。二维码只在本机生成。</p></div>');
      $('shareRoomLink').value = link;
      $('shareRoomLink').addEventListener('click', e => e.target.select());
      $('shareCopyBtn').addEventListener('click', () => instance.copyRoomLink());
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(link); qr.make();
        $('roomQr').innerHTML = qr.createSvgTag({ cellSize: 5, margin: 20, scalable: true, title: '房间链接二维码', alt: '扫描后打开下方房间链接' });
      } catch (_) {
        $('roomQr').textContent = '暂时无法生成二维码，请复制下方链接。';
      }
    }
    $('shareRoomBtn').addEventListener('click', () => {
      const link = roomLink();
      if (!link) { getApp()?.showNotification('房间尚未准备好，请稍后再试', 'warning'); return; }
      if (mobile.matches && typeof navigator.share === 'function') {
        // Invoke before any await/Promise boundary to preserve user activation.
        try {
          navigator.share({ title: '密链 Cipheroom 房间', url: link }).catch(error => {
            if (error?.name !== 'AbortError') showShare(link);
          });
        } catch (error) { if (error?.name !== 'AbortError') showShare(link); }
      } else showShare(link);
    });
    let retentionPending = false, retentionRoom = null;
    function duration(seconds) {
      if (seconds % 86400 === 0) return `${seconds / 86400} 天`;
      if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
      if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
      return `${seconds} 秒`;
    }
    async function refreshRetention() {
      const instance = getApp(), room = instance?.currentRoom;
      if (!room || retentionPending) return;
      retentionPending = true;
      $('refreshRetentionBtn').disabled = true;
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const endpoint = new URL(instance.getApiUrl('room-info.php'), location.href);
        endpoint.searchParams.set('room', room);
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        const result = await response.json(), data = result.data;
        if (!response.ok || !result.success || !data || data.cleanup_mode !== 'lazy' ||
            ![data.retention_seconds, data.last_activity, data.expires_at, data.now].every(Number.isFinite) || data.retention_seconds <= 0) throw new Error('unavailable');
        if (getApp()?.currentRoom !== room) return;
        retentionRoom = room;
        const rule = `无活动 ${duration(data.retention_seconds)}后可清理`;
        $('retentionRule').textContent = rule;
        $('roomExpiryText').textContent = rule;
        const expiry = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(new Date(data.expires_at * 1000));
        $('retentionExpiry').textContent = `当前预计到期：${expiry}${data.expires_at <= data.now ? '（已达到可清理时间）' : ''}。此时间随房间活动更新。`;
      } catch (_) {
        if (getApp()?.currentRoom === room) {
          $('retentionRule').textContent = '暂无法读取存放期限，请稍后更新。';
          $('retentionExpiry').textContent = '';
          $('roomExpiryText').textContent = '期限暂无法读取';
        }
      } finally { clearTimeout(timeout); retentionPending = false; $('refreshRetentionBtn').disabled = false; }
    }
    $('refreshRetentionBtn').addEventListener('click', refreshRetention);
    $('roomDetails').addEventListener('toggle', () => { if ($('roomDetails').open) refreshRetention(); });
    $('roomExpiryBtn').addEventListener('click', () => {
      if (mobile.matches) setDrawer(true, false);
      $('roomDetails').open = true;
      $('roomDetails').querySelector('summary').focus();
      refreshRetention();
    });
    const readyRetention = setInterval(() => {
      if (!getApp()?.currentRoom) return;
      clearInterval(readyRetention); refreshRetention();
    }, 500);
    setInterval(() => { if (!document.hidden) refreshRetention(); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRetention(); });
    new MutationObserver(() => { if (getApp()?.currentRoom !== retentionRoom) refreshRetention(); }).observe($('currentRoomBadge'), { childList: true });
    // Reuse the existing upload action across the whole transfer surface.
    const stage = document.querySelector('.history-stage');
    let dragDepth = 0;
    const isFileDrag = e => Array.from(e.dataTransfer?.types || []).includes('Files');
    stage.addEventListener('dragenter', e => {
      if (!isFileDrag(e)) return;
      e.preventDefault(); dragDepth++; stage.classList.add('is-dragover');
    });
    stage.addEventListener('dragover', e => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    stage.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; stage.classList.remove('is-dragover'); } });
    stage.addEventListener('drop', e => {
      if (!isFileDrag(e)) return;
      e.preventDefault(); dragDepth = 0; stage.classList.remove('is-dragover');
      const instance = getApp();
      if (!instance || !e.dataTransfer.files.length) return;
      if (instance.isUploading) { instance.showNotification('请等待当前上传完成', 'warning'); return; }
      instance.handleFileSelect({ target: { files: e.dataTransfer.files } });
    });
    const latest = $('scrollLatestBtn');
    function updateLatest() { latest.hidden = list.scrollHeight - list.scrollTop - list.clientHeight < 80; }
    list.addEventListener('scroll', updateLatest, { passive: true });
    latest.addEventListener('click', () => { list.scrollTo({ top: list.scrollHeight, behavior: reduced.matches ? 'auto' : 'smooth' }); getApp()?.hideNewMsgToast(); });
    let layoutFrame = 0;
    function syncHistory() {
      if (layoutFrame) return;
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = 0;
        $('emptyGuide').hidden = Boolean(list.querySelector('.history-item'));
        grow(); updateLatest();
      });
    }
    new MutationObserver(syncHistory).observe(list, { childList: true, subtree: true });
    new ResizeObserver(updateLatest).observe(list);
    new ResizeObserver(entries => {
      const entry = entries[0], box = entry.borderBoxSize;
      const height = (Array.isArray(box) ? box[0] : box)?.blockSize || entry.target.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--composer-height', height + 'px');
    }).observe(document.querySelector('.composer-bar'));
    function syncTheme() {
      const auto = (localStorage.getItem('theme') || 'auto') === 'auto';
      $('systemThemeBtn').textContent = `跟随系统外观：${auto ? '已启用' : '未启用'}`;
      const dark = document.documentElement.dataset.theme === 'dark';
      document.querySelector('meta[name="theme-color"]').content = dark ? '#191c19' : '#f4f0e8';
    }
    new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    moreBtn.addEventListener('click', syncTheme);
    // Keep the composer above the on-screen keyboard without locking zoom.
    function viewportFit() {
      if (window.visualViewport && window.visualViewport.scale === 1) $('app').style.height = window.visualViewport.height + 'px';
      else $('app').style.removeProperty('height');
      grow();
    }
    window.visualViewport?.addEventListener('resize', viewportFit);
    window.addEventListener('resize', viewportFit);
    // App-generated incoming-message affordance remains keyboard reachable.
    new MutationObserver(records => {
      records.forEach(record => record.addedNodes.forEach(node => {
        if (node.nodeType !== 1 || !node.matches('.new-msg-toast')) return;
        node.setAttribute('role', 'button'); node.tabIndex = 0;
        node.setAttribute('aria-label', '有新内容，回到最新');
        node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); node.click(); } });
      }));
    }).observe(document.body, { childList: true });
    syncHistory(); syncTheme(); viewportFit();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
