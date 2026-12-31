// 应用程序逻辑

class SecureTransferApp {

    constructor() {

        this.currentRoom = null;

        this.pollInterval = null;

        this.lastMessageId = 0;

        this.lastClearId = null;  // 清空检查ID缓存

        this.isUploading = false;

        this.currentUpload = null;  // 存储当前上传的XMLHttpRequest

        this.apiBasePath = '/api/'; // 默认API路径，将在init中更新

        this.voiceSupported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

        this.voiceRecorder = null;

        this.voiceStream = null;

        this.voiceChunks = [];

        this.currentEncryption = { enabled: false, key: null };

        this.voiceRecordingStart = null;

        this.voiceRecordingTimer = null;

        this.voiceSendOnStop = false;

        this.voiceCache = new Map();

        this.voiceElements = {};

        this.clientJoinBaseline = 0;

        this.clientHeartbeatTimer = null;

        this.clientsRefreshTimer = null;

        // Server time calibration (seconds): serverTimestamp - clientNow
        this.serverTimeDeltaSec = 0;
        // Local ticker for updating client durations without extra network
        this.clientsTickerTimer = null;

        // Auto-scroll state: only scroll to bottom when appropriate
        this._autoScroll = true;
        this._justSent = false;



        this.init();

    }



    // 动态检测API基础路径 - 增强版本

    async detectApiPath() {

        const path = window.location.pathname;

        console.log('检测API路径 - 当前路径:', path);



        const possiblePaths = [];



        // 如果当前路径包含子目录（如 /ts/），添加子目录API路径

        if (path !== '/' && path !== '/index.html') {

            const pathParts = path.split('/').filter(part => part);

            console.log('路径部分:', pathParts);

            if (pathParts.length > 0) {

                const baseDir = pathParts[0];

                possiblePaths.push(`/${baseDir}/api/`);

            }

        }



        // 添加默认路径

        possiblePaths.push('/api/');



        // 测试每个可能的路径

        for (const testPath of possiblePaths) {

            console.log('测试API路径:', testPath);

            try {

                const response = await fetch(testPath + 'server-info.php', { method: 'HEAD' });

                if (response.ok || response.status === 405) { // 405 = Method Not Allowed，说明文件存在

                    console.log('找到有效的API路径:', testPath);

                    return testPath;

                }

            } catch (e) {

                console.log('路径测试失败:', testPath, e.message);

            }

        }



        // 如果所有测试都失败，使用默认路径

        console.log('使用默认API路径: /api/');

        return '/api/';

    }



    // 初始化API路径

    async initApiPath() {

        this.apiBasePath = await this.detectApiPath();

        console.log('最终API路径:', this.apiBasePath);

    }



    // 构建API URL

    getApiUrl(endpoint) {

        return this.apiBasePath + endpoint;

    }



    async init() {
        // Parse credentials locally before any API or state reconciliation.
        const initial = window.location.href;
        if (this.initApiPathV2) await this.initApiPathV2();
        else await this.initApiPath();
        this.initializeTheme();
        this.bindEvents();
        this.bindKeyControls();
        this.updateEncryptionStatus();
        this.setupLifecycleHandlers();
        window.addEventListener('pagehide', () => this.releaseMedia());
        window.addEventListener('hashchange',()=>{
            if(!/^#(?:key|invite)=/.test(window.location.hash) || !this.guardRoomChange())return;
            this.enterInvitation(window.location.href).catch(error=>this.showNotification(error.message,'error'));
        });
        try {
            if (new URL(initial).searchParams.has('room') || /^#(?:key|invite)=/.test(new URL(initial).hash)) await this.enterInvitation(initial);
            else await this.createNewRoom();
            this._restorePromise=this.restoreTransfers();
            try {await this._restorePromise;} finally {this._restorePromise=null;}
            if (window.CipheroomStream) window.CipheroomStream.cleanup().catch(()=>{
                this.showNotification('未能清理过期文件缓存，请检查浏览器存储权限','warning');
            });
        } catch (error) {
            this.setKeyState('error', '房间尚未就绪：' + error.message);
            this.showNotification('房间尚未就绪：' + error.message, 'error');
        }
        this.checkServerConfig();
    }



    // 检查服务器配置

    async checkServerConfig() {

        try {

            const response = await fetch(this.getApiUrl('server-info.php'));

            if (!response.ok) {

                console.warn('服务器信息接口不可用');

                return;

            }

            const config = await response.json();

            // Calibrate server time delta if timestamp provided
            if (config && typeof config.timestamp === 'number') {
                try {
                    const clientNowSec = Math.floor(Date.now() / 1000);
                    this.serverTimeDeltaSec = (config.timestamp || 0) - clientNowSec;
                } catch (_) { /* ignore */ }
            }



            if (config.status === 'NEEDS_CONFIGURATION') {

                console.warn('服务器配置需要调整:', config.recommendations);

                // 只在需要配置时显示提示

                if (config.recommendations.length > 0) {

                    const msg = '检测到服务器配置问题，可能影响文件上传。请查看控制台或联系管理员。';

                    this.showNotification(msg, 'warning');

                }

            }

        } catch (error) {

            console.warn('无法获取服务器配置:', error);

        }

    }



    // 更新房间信息显示

    updateRoomInfo() {
        const input = document.getElementById('roomIdInput');
        if (input) input.value = '';
        this.updateRoomBadge();
    }



    // Room admission and sharing are defined once, alongside the presence handlers below.



    fallbackCopyText(text) {

        const textArea = document.createElement('textarea');

        textArea.value = text;

        textArea.style.position = 'fixed';

        textArea.style.left = '-999999px';

        textArea.style.top = '-999999px';

        document.body.appendChild(textArea);

        textArea.focus();

        textArea.select();



        try {

            document.execCommand('copy');

            this.showNotification('房间链接已复制到剪贴板', 'success');

        } catch (error) {

            console.error('降级复制也失败:', error);

            this.showNotification('操作失败: ' + (error && error.message ? error.message : String(error)), 'error');

        }



        document.body.removeChild(textArea);

    }



    // 更新加密状态显示

    updateEncryptionStatus() {

        const encryptionBtn = document.getElementById('encryptionBtn');
        const encryptionIcon = document.getElementById('encryptionIcon');
        const encryptionText = document.getElementById('encryptionText');

        if (!encryptionBtn || !encryptionIcon || !encryptionText) {
            return;
        }

        const encryption = window.encryption;
        const lockedIconMarkup = '<path d="M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z"/>';
        const unlockedIconMarkup = '<path d="M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10A2,2 0 0,1 6,8H15V6A3,3 0 0,0 12,3A3,3 0 0,0 9,6H7A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,17A2,2 0 0,0 14,15A2,2 0 0,0 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17Z"/>';

        // 移除所有状态类
        encryptionBtn.classList.remove('enabled', 'disabled');

        if (!encryption || !encryption.isSupported) {
            encryptionIcon.innerHTML = unlockedIconMarkup;
            encryptionText.textContent = '不可用';
            encryptionBtn.classList.add('disabled');
            encryptionBtn.disabled = true;
            encryptionBtn.title = '当前环境不支持加密';
            return;
        }

        if (encryption.roomKey) {
            encryptionIcon.innerHTML = lockedIconMarkup;
            encryptionText.textContent = '已加密';
            encryptionBtn.classList.add('enabled');
            encryptionBtn.disabled = false;
            encryptionBtn.title = '房间加密已启用，点击切换';
        } else {
            encryptionIcon.innerHTML = unlockedIconMarkup;
            encryptionText.textContent = '未加密';
            encryptionBtn.classList.add('disabled');
            encryptionBtn.disabled = false;
            encryptionBtn.title = '未加密模式，点击启用加密';
        }

    }



    // 主题初始化

    initializeTheme() {

        const savedTheme = localStorage.getItem('theme') || 'auto';

        this.applyTheme(savedTheme);

    }



    // 应用主题

    applyTheme(theme) {

        const html = document.documentElement;

        const themeToggle = document.getElementById('themeToggle');

        const lightIcon = themeToggle ? themeToggle.querySelector('.theme-light') : null;

        const darkIcon = themeToggle ? themeToggle.querySelector('.theme-dark') : null;



        let actualTheme = theme;



        if (theme === 'auto') {

            // 跟随系统主题

            actualTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

        }



        if (actualTheme === 'dark') {

            html.setAttribute('data-theme', 'dark');

            if (lightIcon) lightIcon.style.display = 'none';

            if (darkIcon) darkIcon.style.display = 'block';

        } else {

            html.setAttribute('data-theme', 'light');

            if (lightIcon) lightIcon.style.display = 'block';

            if (darkIcon) darkIcon.style.display = 'none';

        }



        localStorage.setItem('theme', theme);

    }



    // 切换主题

    toggleTheme() {

        const effectiveTheme = document.documentElement.getAttribute('data-theme');
        // Toggle what is visible; following the system is a separate control.
        this.applyTheme(effectiveTheme === 'dark' ? 'light' : 'dark');

    }



    // 绑定事件

    bindEvents() {

        // 发送消息

        const _sendBtn = document.getElementById('sendBtn');
        if (_sendBtn) {
            _sendBtn.addEventListener('click', () => this.sendMessage());
        }

        const _msgInput = document.getElementById('messageInput');
        if (_msgInput) {
            _msgInput.addEventListener('input', () => { this._draftVersion=(this._draftVersion||0)+1; this._activeSyncUntil=Date.now()+30000; if((this._pollDelay||0)>2000 && !document.hidden)this.startPolling(); });
            let composing = false;
            let compositionEndedAt = -Infinity;
            let nativeImeKeyStamp = -Infinity;
            _msgInput.addEventListener('compositionstart', () => { composing = true; });
            _msgInput.addEventListener('compositionend', e => { composing = false; compositionEndedAt = e.timeStamp; });
            _msgInput.addEventListener('blur', () => { composing = false; compositionEndedAt = nativeImeKeyStamp = -Infinity; });
            _msgInput.addEventListener('keydown', (e) => {
                // Some IMEs report Enter before compositionend; older engines use 229.
                if (e.keyCode === 229 || e.which === 229) {
                    if (e.isTrusted) nativeImeKeyStamp = e.timeStamp;
                    return;
                }
                if (composing || e.isComposing) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                    // Android can emit confirmation Enter after compositionend and
                    // native 229, with slightly different event timestamps. Match only
                    // that trusted native burst; ordinary desktop Enter stays immediate.
                    const nativeConfirmation = e.isTrusted && e.timeStamp >= nativeImeKeyStamp &&
                        e.timeStamp - nativeImeKeyStamp <= 16 && e.timeStamp - compositionEndedAt <= 50;
                    if (e.timeStamp < compositionEndedAt || nativeConfirmation) {
                        nativeImeKeyStamp = -Infinity;
                        return;
                    }
                    e.preventDefault();
                    this.sendMessage();
                }
                nativeImeKeyStamp = -Infinity;
            });
        }



        // 粘贴按钮 - 由 enhanced-ui.js 处理，避免重复绑定

        // 加密按钮
        const _encryptionBtn = document.getElementById('encryptionBtn');
        if (_encryptionBtn) {
            _encryptionBtn.addEventListener('click', () => this.toggleE2EE());
        }



        // 文件上传

        const _uploadArea = document.getElementById('uploadArea');
        const _fileInput = document.getElementById('fileInput');
        if (_uploadArea) {
            _uploadArea.addEventListener('click', () => {
                if (_fileInput) {
                    _fileInput.click();
                }
            });
        }



        if (_uploadArea) {
            _uploadArea.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.classList.add('dragover');
            });
        }



        if (_uploadArea) {
            _uploadArea.addEventListener('dragleave', (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.classList.remove('dragover');
            });
        }



        if (_uploadArea) {
            _uploadArea.addEventListener('drop', (e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.classList.remove('dragover');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    this.handleFileSelect({ target: { files: e.dataTransfer.files } });
                }
            });
        }



        if (_fileInput) {
            _fileInput.addEventListener('change', (e) => this.handleFileSelect(e));
        }

        const _cancelUpload = document.getElementById('cancelUploadBtn');
        if (_cancelUpload) {
            _cancelUpload.addEventListener('click', () => this.cancelUpload());
        }

        // History scroll behavior and dblclick-to-copy
        const _historyList = document.getElementById('historyList');
        if (_historyList) {
            const updateAutoScroll = () => {
                const nearBottom = (_historyList.scrollTop + _historyList.clientHeight) >= (_historyList.scrollHeight - 40);
                this._autoScroll = nearBottom;
                if (nearBottom && typeof this.hideNewMsgToast === 'function') this.hideNewMsgToast();
            };
            updateAutoScroll();
            _historyList.addEventListener('scroll', updateAutoScroll);

            _historyList.addEventListener('dblclick', async (e) => {
                try {
                    const itemEl = e.target.closest('.history-item');
                    if (!itemEl) return;
                    const textEl = itemEl.querySelector('.message-content');
                    if (!textEl) return;
                    const text = itemEl._rawMessage;
                    if (!text) return;
                    const ok = await this.copyToClipboard(text);
                    this.showNotification(ok ? '已复制' : '复制失败', ok ? 'success' : 'error');
                } catch (_) {}
            });
        }

        // Prepare new-message toast container
        if (typeof this.ensureNewMsgToast === 'function') this.ensureNewMsgToast();



        // 房间操作

        const _joinBtn = document.getElementById('joinRoomBtn');
        const _copyBtn = document.getElementById('copyRoomBtn');
        const _newBtn = document.getElementById('newRoomBtn');
        if (_joinBtn) _joinBtn.addEventListener('click', () => this.joinOrCreateRoom());
        const _joinMenuBtn = document.getElementById('joinRoomMenuBtn');
        if (_joinMenuBtn) _joinMenuBtn.addEventListener('click', () => {
            const mm = document.getElementById('moreMenu'); if (mm) mm.style.display = 'none';
            this.joinOrCreateRoom();
        });
        if (_copyBtn) _copyBtn.addEventListener('click', () => this.copyRoomLink());
        const _copyMenuBtn = document.getElementById('copyRoomMenuBtn');
        if (_copyMenuBtn) _copyMenuBtn.addEventListener('click', () => {
            const mm = document.getElementById('moreMenu'); if (mm) mm.style.display = 'none';
            this.copyRoomLink();
        });
        if (_newBtn) _newBtn.addEventListener('click', () => this.createNewRoom());



        // 其他操作

        const _themeToggle = document.getElementById('themeToggle');
        const _systemThemeBtn = document.getElementById('systemThemeBtn');
        const _clearRoomBtn = document.getElementById('clearRoomBtn');
        const _refreshBtn = document.getElementById('refreshBtn');
        if (_themeToggle) _themeToggle.addEventListener('click', () => this.toggleTheme());
        if (_systemThemeBtn) _systemThemeBtn.addEventListener('click', () => this.toggleFollowSystem());
        if (_clearRoomBtn) _clearRoomBtn.addEventListener('click', () => this.clearRoom());
        if (_refreshBtn) _refreshBtn.addEventListener('click', () => this.loadHistory(true));
        // 初始化“跟随系统外观”按钮文本
        try {
            const savedTheme = localStorage.getItem('theme') || 'auto';
            if (_systemThemeBtn) {
                _systemThemeBtn.textContent = (savedTheme === 'auto') ? '跟随系统外观：已启用' : '跟随系统外观：未启用';
            }
        } catch (_) {}

        // Build a compact "More" menu to hold secondary actions
        this.setupMoreMenu && this.setupMoreMenu();



        // 关闭提示横幅

        const dismissBtn = document.getElementById('dismissBanner');

        if (dismissBtn) {

            dismissBtn.addEventListener('click', () => {

                document.querySelector('.info-banner').style.display = 'none';

                localStorage.setItem('bannerDismissed', 'true');

            });

        }



        // 检查是否已关闭横幅

        if (localStorage.getItem('bannerDismissed') === 'true') {

            const banner = document.querySelector('.info-banner');

            if (banner) banner.style.display = 'none';

        }



        // 模态框

        const _modalClose = document.getElementById('modalClose');
        if (_modalClose) _modalClose.addEventListener('click', () => this.closeModal());
        const _modal = document.getElementById('modal');
        if (_modal) {
            _modal.addEventListener('click', (e) => {
                if (e.target && e.target.id === 'modal') {
                    this.closeModal();
                }
            });
        }



        // 房间输入框回车

        const _roomInput = document.getElementById('roomIdInput');
        if (_roomInput) {
            _roomInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.repeat) {
                    e.preventDefault();
                    this.joinOrCreateRoom();
                }
            });
        }



        this.initializeVoiceControls();



        // 系统主题变化监听

        try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {

            const currentTheme = localStorage.getItem('theme') || 'auto';

            if (currentTheme === 'auto') {

                this.applyTheme('auto');

            }

        }); } catch (_) {}
        // Safari/iOS fallback: addListener
        try {
            const _mql = window.matchMedia('(prefers-color-scheme: dark)');
            if (_mql && typeof _mql.addListener === 'function') {
                _mql.addListener(() => {
                    const currentTheme = localStorage.getItem('theme') || 'auto';
                    if (currentTheme === 'auto') {
                        this.applyTheme('auto');
                    }
                });
            }
        } catch (_) {}

    }



    // 从剪贴板粘贴

    async pasteFromClipboard() {

        try {

            const text = await navigator.clipboard.readText();

            const messageInput = document.getElementById('messageInput');

            const start = messageInput.selectionStart;

            const end = messageInput.selectionEnd;

            const currentValue = messageInput.value;



            messageInput.value = currentValue.substring(0, start) + text + currentValue.substring(end);

            messageInput.selectionStart = messageInput.selectionEnd = start + text.length;

            messageInput.dispatchEvent(new Event('input'));
            messageInput.focus();



        } catch (error) {

            console.warn('剪贴板访问失败:', error);

            this.showNotification('剪贴板访问失败，请手动粘贴', 'warning');

        }

    }



    // 发送消息

    messageStatus(text, retry = false) {
        let status=document.getElementById('messageSendStatus');
        if(!status) {status=document.createElement('div');status.id='messageSendStatus';status.setAttribute('role','status');(document.querySelector('.composer-bar') || document.body).append(status);}
        status.textContent=text;
        if(retry) {const button=document.createElement('button');button.type='button';button.textContent='重试';button.addEventListener('click',()=>this.sendMessage());status.append(button);}
    }

    requestId() {
        const bytes = new Uint8Array(24);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    }

    pendingMessageKey(room = this.currentRoom, client = this.clientId, instance = this.roomInstance) {
        return 'cipheroom-pending-message-v1:' + room + ':' + client + (instance ? ':' + instance : '');
    }

    roomParams(room = this.currentRoom, instance = this.roomInstance, mode = this.roomMode) {
        const params = new URLSearchParams({room});
        if (instance) { params.set('room_instance', instance); params.set('mode', mode); }
        return params;
    }

    downloadURL(room, filename, instance = this.roomInstance, mode = this.roomMode) {
        const params = this.roomParams(room, instance, mode);
        params.set('file', filename);
        return this.getApiUrl('download.php') + '?' + params;
    }

    bindingError(error) {
        if (!this.roomInstance || !['ROOM_MODE_MISMATCH', 'ROOM_INSTANCE_MISMATCH', 'ROOM_NOT_FOUND',
            'UNSUPPORTED_ENVELOPE_VERSION', 'DROP_ROOM'].includes(error)) return false;
        this.checkRoomBinding({mode: 'invalid'});
        return true;
    }

    async requestJSON(url, options = {}) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        try {
            const response = await fetch(url, {...options, signal:controller.signal, cache:'no-store'});
            const result = await response.json();
            if (!response.ok || !result.success) {
                const error = new Error(result.error || 'HTTP ' + response.status);
                error.status = response.status; throw error;
            }
            return result.data;
        } finally { clearTimeout(timeout); }
    }

    requestStatus(record, operation) {
        const params = new URLSearchParams({room:record.room, client_id:record.clientId, request_id:record.requestId, operation});
        if (record.roomInstance) params.set('room_instance', record.roomInstance);
        return this.requestJSON(this.getApiUrl('request-status.php') + '?' + params);
    }

    pendingIsCurrent(record) {
        return !this._bindingInvalid && !this._forgetting && record.room === this.currentRoom && record.clientId === this.clientId && (record.roomInstance || null)===(this.roomInstance || null);
    }

    savePendingMessage(record) {
        // Persist only the prepared opaque payload, not a second plaintext draft.
        const {room, roomInstance, clientId, requestId, payload, firstSubmittedAt, draftVersion, expired, blocked} = record;
        const key=this.pendingMessageKey(room,clientId,roomInstance || null), existing=localStorage.getItem(key);
        if(existing && JSON.parse(existing).requestId!==requestId)throw new Error('另一项发送尚未核对，请保持本页并核对记录');
        localStorage.setItem(key, JSON.stringify({room,roomInstance,clientId,requestId,payload,firstSubmittedAt,draftVersion,expired,blocked}));
        record.persisted = true;
    }

    expirePendingMessage(record) {
        if (!record.expired && Date.now() - record.firstSubmittedAt < 3600000) return false;
        record.expired = true; delete record.payload; delete record.draft;
        try { this.savePendingMessage(record); } catch (_) {}
        if (this.pendingIsCurrent(record)) {
            this.messageStatus(record.blocked ? '发送标识冲突，已停止重试；请核对记录后明确发起新操作。' : '本次发送已超过一小时，不再自动重发。请核对记录，或明确发起新操作。');
            const button = document.createElement('button'); button.type='button'; button.textContent='核对后结束本次操作';
            button.onclick=()=>{ if (!confirm('请先核对房间记录。结束后再次发送将是一个新操作，可能与原记录重复。')) return;
                try { localStorage.removeItem(this.pendingMessageKey(record.room,record.clientId)); } catch (_) { return this.messageStatus('本地状态无法清理，请保留本页后重试。'); }
                if(this.messageUncertain===record)this.messageUncertain=null;this.messageStatus('已结束；草稿保留，再次发送是新操作。'); };
            document.getElementById('messageSendStatus').append(button);
        }
        return true;
    }

    async restorePendingMessage() {
        try {
            // Expire opaque payloads in other rooms too; retain only a small uncertainty marker.
            for (let i=0;i<localStorage.length;i++) {
                const key=localStorage.key(i); if(!key || !key.startsWith('cipheroom-pending-message-v1:'))continue;
                const row=JSON.parse(localStorage.getItem(key));
                if(row && Date.now()-row.firstSubmittedAt>=3600000 && row.payload) {delete row.payload;row.expired=true;localStorage.setItem(key,JSON.stringify(row));}
            }
            const raw=localStorage.getItem(this.pendingMessageKey());
            this.messageUncertain=raw ? JSON.parse(raw) : null;
            const record=this.messageUncertain;
            if(!record)return;
            if(!this.pendingIsCurrent(record) || !/^[A-Za-z0-9_-]{16,128}$/.test(record.requestId) || !Number.isFinite(record.firstSubmittedAt))throw new Error('invalid pending');
            record.persisted=true;record.submitted=true;
            if(this.expirePendingMessage(record))return;
            const input=document.getElementById('messageInput');
            const version=this._draftVersion || 0;
            const text=await window.encryption.decryptMessage(record.payload);
            if(!this.pendingIsCurrent(record) || this.messageUncertain!==record)return;
            if(input && !input.value && (this._draftVersion || 0)===version) {
                input.value=text;record.draft=text;record.draftVersion=version;
            }
            this.messageStatus('正在确认上次发送结果…');
        } catch (_) { this.messageStatus('未决发送状态无法读取；请保留草稿并核对记录，暂不自动重发。'); this._pendingStorageBlocked=true; }
    }

    async finishPendingMessage(record, data, removed = false) {
        const current=this.pendingIsCurrent(record);
        try { const key=this.pendingMessageKey(record.room,record.clientId,record.roomInstance || null), existing=localStorage.getItem(key);if(!existing || JSON.parse(existing).requestId===record.requestId)localStorage.removeItem(key); }
        catch (_) { record.expired=true;this.messageStatus('结果已确认，但本地状态清理失败；请保留本页后重试。');return; }
        if(this.messageUncertain===record)this.messageUncertain=null;
        if(!current)return;
        if(removed) { this.messageStatus('这次发送的记录已撤回或清空，不会重新发送；草稿保留。');return; }
        const input=document.getElementById('messageInput');
        if(input && record.draft !== undefined && input.value===record.draft && (this._draftVersion || 0)===record.draftVersion) {input.value='';input.dispatchEvent(new Event('input'));}
        this.messageStatus('已发送（不代表对方已阅读或保存）');this._justSent=true;
        if(data && data.id) {
            if(!this._ownMessageIds)this._ownMessageIds=new Set();this._ownMessageIds.add(data.id);
            // A receipt can predate a clear already observed here. Only history may
            // display messages, for initial POSTs as well as recovered/status receipts.
        }
        if(this.requestSync)this.requestSync(true);else this.loadHistory(true);
    }

    async confirmPendingMessage(record, allowPost = true) {
        if(this._forgetting || this._messageFlight || this._clearSyncPending || !this.pendingIsCurrent(record))return;
        if(this.roomMode==='e2ee-v1' && (this._checkingKey || !this.hasBoundKey() || record.payload?.encrypted!==true || record.payload?.envelopeVersion!==1))return;
        this._messageFlight=true;this.messageSending=true;
        const settle=async state=>{
            if(!state || !['committed','removed','missing'].includes(state.state))throw new Error('无效回执');
            if(state.state==='committed' && (!state.result || !state.result.id))throw new Error('回执缺少结果');
            if(state.state!=='missing') {await this.finishPendingMessage(record,state.result,state.state==='removed');return true;}return false;
        };
        try {
            if(this.expirePendingMessage(record))return;
            if(!record.persisted)this.savePendingMessage(record);
            this.messageStatus('正在确认发送结果…');
            if(record.submitted) {
                if(await settle(await this.requestStatus(record,'message')))return;
                if(!allowPost || !this.pendingIsCurrent(record))return;
            }
            if(this.expirePendingMessage(record))return;
            record.submitted=true;
            try {
                const data=await this.requestJSON(this.getApiUrl('send-message.php'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({room:record.room,mode:this.roomMode,room_instance:record.roomInstance || undefined,client_id:record.clientId,request_id:record.requestId,message:record.payload})});
                await this.finishPendingMessage(record,data,data && data.request_state==='removed');
            } catch(error) {
                if(error.status===409) {record.blocked=true;record.expired=true;this.expirePendingMessage(record);return;}
                if(await settle(await this.requestStatus(record,'message')))return;
                if(this.pendingIsCurrent(record))this.messageStatus('正在确认结果；尚无回执，将使用同一标识安全重试。');
            }
        } catch (_) {
            if(this.pendingIsCurrent(record))this.messageStatus(record.persisted ? '正在确认结果；暂时无法核对，草稿保留，不会换标识重复发送。' : '本地保存失败，尚未提交；草稿保留，请保持本页并重试。',true);
        } finally {
            record.attempts=(record.attempts||0)+1;record.nextCheckAt=Date.now()+Math.min(12000,2000*2**Math.min(3,record.attempts-1));
            this.messageSending=false;this._messageFlight=false;
        }
    }

    async sendMessage() {
        const input=document.getElementById('messageInput');
        if(!input || this._checkingKey || this._roomEntryBusy || this._forgetting || this._clearSyncPending || this.messageSending || this._pendingStorageBlocked)return;
        if (this._bindingInvalid || this.roomMode === 'e2ee-v1' && !this.hasBoundKey()) {this.showNotification('房间已锁定，请先导入完整链接或口令邀请', 'warning');return;}
        let record=this.messageUncertain;
        if(record && this.pendingIsCurrent(record)) {if(!record.blocked)return this.confirmPendingMessage(record);return;}
        const room=this.currentRoom, clientId=this.clientId, draft=input.value, draftVersion=this._draftVersion || 0;
        if(!draft.trim() || !room || !clientId)return;
        this.messageSending=true;this.messageStatus('准备发送…');
        try {
            const payload = this.roomMode === 'compat-v1' ? {encrypted: false, data: draft.trim()} : await window.encryption.encryptMessage(draft.trim());
            if(room!==this.currentRoom || clientId!==this.clientId || this._forgetting)return;
            if(this.roomMode==='e2ee-v1' && (payload.encrypted!==true || payload.envelopeVersion!==1))throw new Error('消息未能加密，未发送');
            record={room,roomInstance:this.roomInstance,clientId,requestId:this.requestId(),payload,firstSubmittedAt:Date.now(),draft,draftVersion};
            this.messageUncertain=record;
        } catch(error) {this.messageStatus('准备失败，草稿保留：'+error.message,true);return;}
        finally {this.messageSending=false;}
        return this.confirmPendingMessage(record);
    }

    copyMessageButton(container, text) {
        container._rawMessage=text;
        const button=document.createElement('button');button.type='button';button.className='copy-message-btn';button.textContent='复制文字';
        button.addEventListener('click',async()=>{const ok=await this.copyToClipboard(text);this.showNotification(ok?'文字已复制':'复制失败',ok?'success':'error');});
        (container.querySelector('.message-meta') || container).append(button);
    }

    guardRoomChange() {
        if(this._clearSyncPending || this.messageSending || this.messageUncertain && this.pendingIsCurrent(this.messageUncertain) || this.isUploading || this.queueRunning || this.voiceRecorder && this.voiceRecorder.state==='recording') {
            this.showNotification('请先处理发送中的文字、录音或暂停文件传输，再切换房间', 'warning');return false;
        }
        if((this.transfers||[]).some(t=>t.state==='waiting')) {this.showNotification('请先暂停或取消等待中的文件，再切换房间','warning');return false;}
        this.releaseMedia();this.messageStatus('');this._pendingStorageBlocked=false;return true;
    }

    releaseMedia() {
        this._previewVersion=(this._previewVersion||0)+1;
        this.voiceCache?.clear();
        for(const output of this._streamOutputs || [])if(output.purpose!=='save')this.releaseOutput(output).catch(()=>{});
        if(this.previewController)this.previewController.abort();
        if(this.previewUrl) {URL.revokeObjectURL(this.previewUrl);this.previewUrl=null;}
        document.querySelectorAll('audio[data-object-url]').forEach(audio=>{audio.pause();URL.revokeObjectURL(audio.dataset.objectUrl);audio.removeAttribute('data-object-url');audio.removeAttribute('src');});
        if(this.downloadUrls) {for(const url of this.downloadUrls)URL.revokeObjectURL(url);this.downloadUrls.clear();}
    }

    decorateFile(container, fileInfo, room) {
        container._fileInfo=fileInfo;container._fileRoom=room;
        const detail=document.createElement('span');detail.className='file-type';detail.textContent=(fileInfo.type || fileInfo.mime || '文件')+' · '+this.formatFileSize(fileInfo.size || 0);
        (container.querySelector('.file-bubble-info')||container).append(detail);
        const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.className='file-select-checkbox';checkbox.setAttribute('aria-label','选择 '+(fileInfo.name||'文件'));
        checkbox.addEventListener('change',()=>this.updateBatchDownload());container.prepend(checkbox);
        if(fileInfo.voice) {
            const button=document.createElement('button');button.type='button';button.className='download-btn';button.textContent='下载语音';button.addEventListener('click',()=>this.downloadFile(fileInfo.filename,fileInfo.name,!!fileInfo.encrypted,room,fileInfo));
            container.append(button);
        }
        if(/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(fileInfo.type || fileInfo.mime || '')) {
            const preview=document.createElement('button');preview.type='button';preview.className='preview-image';preview.textContent='预览图片';preview.addEventListener('click',()=>this.previewImage(fileInfo,room));
            (container.querySelector('.bubble-actions')||container).append(preview);
        }
    }

    updateBatchDownload() {
        let bar=document.querySelector('.batch-download-bar');
        if(!bar) {bar=document.createElement('div');bar.className='batch-download-bar';const anchor=document.querySelector('.history-stage');if(anchor)anchor.before(bar);else document.body.append(bar);}
        const selected=[...document.querySelectorAll('.file-select-checkbox:checked')];bar.hidden=selected.length===0;bar.textContent='已选择 '+selected.length+' 项；浏览器可能询问多文件下载权限。';
        const button=document.createElement('button');button.type='button';button.textContent='逐个下载';button.addEventListener('click',async()=>{
            button.disabled=true;for(const box of selected) {const row=box.closest('.history-item');if(!row || row._fileRoom!==this.currentRoom)break;const info=row._fileInfo;await this.downloadFile(info.filename,info.name,!!info.encrypted,row._fileRoom,info);}
            button.disabled=false;
        });bar.append(button);
    }

    async releaseOutput(output) {
        if(output.releasing)return output.releasing;
        if(output.timer)clearTimeout(output.timer);
        if(output.url)URL.revokeObjectURL(output.url);
        output.releasing=Promise.resolve().then(()=>output.cleanup?.()).finally(()=>this._streamOutputs?.delete(output));
        return output.releasing;
    }

    async streamFile(fileInfo, room, purpose, signal) {
        if(this._forgetting || room!==this.currentRoom || !window.encryption.roomKey || !fileInfo?.fileEnvelope)throw new Error('请先解锁房间或重新载入文件');
        const controller=new AbortController(),abort=()=>controller.abort();
        if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
        const generation=this._historyGeneration;
        this._downloads ||= new Set();this._streamOutputs ||= new Set();
        const job={room,controller};this._downloads.add(job);
        this.setKeyState('decrypting');
        job.done=(async()=>{
            const response=await fetch(this.downloadURL(room, fileInfo.filename),{cache:'no-store',signal:controller.signal});
            if(!response.ok)throw new Error('下载失败 HTTP '+response.status);
            const result=await window.CipheroomStream.download(response,fileInfo.fileEnvelope,window.encryption,{signal:controller.signal});
            if(controller.signal.aborted || this._forgetting || room!==this.currentRoom || generation!==this._historyGeneration){await result.cleanup?.();throw new Error('下载已停止');}
            const blob=result.file || result.blob;
            if(!blob){await result.cleanup?.();throw new Error('未能保存解密文件');}
            const output={room,purpose,blob,cleanup:result.cleanup};this._streamOutputs.add(output);
            return output;
        })();
        try {const output=await job.done;this.updateEncryptionStatus();return output;}
        catch(error){if(!this._forgetting)this.setKeyState('error','解密失败：'+error.message);throw error;}
        finally{signal?.removeEventListener('abort',abort);this._downloads.delete(job);}
    }

    async fetchFileBlob(fileInfo, room, signal) {
        if(room!==this.currentRoom)throw new Error('房间已切换');
        if(this.roomMode==='e2ee-v1' || fileInfo.fileEnvelope)return (await this.streamFile(fileInfo,room,'preview',signal)).blob;
        const response=await fetch(this.downloadURL(room, fileInfo.filename),{cache:'no-store',signal});
        if(!response.ok)throw new Error('取回失败 HTTP '+response.status);
        const blob=await response.blob();
        if(room!==this.currentRoom)throw new Error('房间已切换');
        if(fileInfo.encrypted && window.encryption.isSupported && window.encryption.roomKey) {
            const result=await window.encryption.decryptFile(new Blob([blob],{type:'application/octet-stream'}),fileInfo.name);
            if(!result)throw new Error('解密失败');return result;
        }
        return blob;
    }

    async previewImage(fileInfo, room) {
        this.releaseMedia();const version=this._previewVersion;
        this.showModal('图片预览','<p role="status">正在加载图片…</p>');
        const controller=new AbortController();this.previewController=controller;
        try {
            const blob=await this.fetchFileBlob(fileInfo,room,controller.signal);
            if(version!==this._previewVersion || room!==this.currentRoom)return;
            const imageType=/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(blob.type) ? blob.type : (fileInfo.type || fileInfo.mime || '');
            if(!/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(imageType))throw new Error('不支持预览此类型');
            this.previewUrl=URL.createObjectURL(new Blob([blob],{type:imageType}));
            const image=document.createElement('img');image.className='preview-image';image.alt=fileInfo.name || '图片';image.src=this.previewUrl;image.style.maxWidth='100%';image.style.maxHeight='65vh';
            image.onerror=()=>{if(version===this._previewVersion)this.previewFailure(fileInfo,room,'图片无法显示');};
            document.getElementById('modalBody').replaceChildren(image);
        } catch(error) {if(error.name!=='AbortError'&&version===this._previewVersion)this.previewFailure(fileInfo,room,error.message);}
    }

    previewFailure(info, room, text) {
        if(this.previewUrl) {URL.revokeObjectURL(this.previewUrl);this.previewUrl=null;}
        const body=document.getElementById('modalBody');body.textContent='预览失败：'+text;
        const retry=document.createElement('button');retry.type='button';retry.textContent='重试预览';retry.onclick=()=>this.previewImage(info,room);
        const download=document.createElement('button');download.type='button';download.textContent='下载文件';download.onclick=()=>this.downloadFile(info.filename,info.name,!!info.encrypted,room,info);body.append(retry,download);
    }
    // 文件选择处理
    async handleFileSelect(event) {
        if (this._clearSyncPending) return;
        if (this._checkingKey || this._bindingInvalid || this._forgetting || this._roomEntryBusy || this.roomMode==='e2ee-v1' && !this.hasBoundKey()) {
            if(event.target.type==='file')event.target.value='';
            return this.showNotification('请先解锁房间再添加文件','warning');
        }
        if (!this.currentRoom) return this.showNotification('请先加入一个房间', 'error');
        const files = Array.from(event.target.files || []);
        this.ensureTransferUI();
        for (const file of files) {
            if (file.size > 500 * 1024 * 1024) { this.showNotification(file.name + ' 超过 500MB 限制', 'error'); continue; }
            this.transfers.push({ id: 'task-' + this.requestId(), file, name: file.name, room: this.currentRoom, roomInstance:this.roomInstance, clientId: this.clientId, state: 'waiting', offset: 0, options: {} });
        }
        if (event.target.type === 'file') event.target.value = '';
        this.renderTransfers();
        return this.pumpTransfers();
    }

    ensureTransferUI() {
        if (!this.transfers) this.transfers = [];
        if (document.getElementById('transferQueue')) return;
        const queue = document.createElement('section');
        queue.id = 'transferQueue'; queue.setAttribute('aria-label', '文件传输队列');
        const anchor = document.querySelector('.history-stage, .composer-bar');
        if (anchor) anchor.before(queue); else document.body.append(queue);
        queue.addEventListener('click', e => {
            const button = e.target.closest('button[data-action]');
            if (button) this.transferAction(button.dataset.id, button.dataset.action);
        });
    }

    renderTransfers() {
        this.ensureTransferUI();
        const queue = document.getElementById('transferQueue');
        const labels = {uncertain:'正在确认结果',expired:'已过回执期限',waiting:'等待', preparing:'准备', uploading:'上传中', uploaded:'已上传', failed:'失败', paused:'暂停', cancelled:'取消', restored:'需继续'};
        queue.hidden = !this.transfers.length;
        queue.innerHTML = this.transfers.map(t => {
            const actions = ['waiting','preparing','uploading'].includes(t.state) ? ['pause','cancel'] : ['failed','uncertain'].includes(t.state) ? ['retry','remove'] : ['paused','restored'].includes(t.state) ? ['resume','cancel','remove'] : ['remove'];
            if (t.restartRequired && ['failed','paused','restored'].includes(t.state)) actions.splice(0, actions.length, 'restart', 'remove');
            const names = {pause:'暂停',cancel:'取消',resume:'继续',retry:'重试',restart:'重新上传',remove:'移除'};
            const scope=t.tabOnly && t.persisted ? ' · 存储受限，仅本标签页可恢复' : '';
            return `<div class="transfer-item" data-transfer-id="${this.escapeHtml(t.id)}"><span class="transfer-name">${this.escapeHtml(t.name)}</span><span class="transfer-state" role="status">${labels[t.state]}${scope}${t.payload ? ' · ' + Math.floor((t.offset || 0) / Math.max(1,t.payload.size) * 100) + '%' : ''}${t.error ? ' · ' + this.escapeHtml(t.error) : ''}${t.room !== this.currentRoom ? ' · 房间 ' + this.escapeHtml(t.room) : ''}${t.restartRequired ? ' · 原上传任务已失效或取消；可使用已准备文件重新上传（从头开始）' : ''}${!t.payload && !['uploaded','cancelled'].includes(t.state) ? ' · 未保存，刷新后需重新选择文件' : ''}${t.payload && !t.persisted && !['uploaded','cancelled'].includes(t.state) ? ' · 仅本页可恢复' : ''}</span><div class="transfer-actions">${actions.map(a => `<button type="button" data-action="${a}" data-id="${this.escapeHtml(t.id)}">${names[a]}</button>`).join('')}</div></div>`;
        }).join('');
    }

    pumpTransfers() {
        if(this._queuePromise)return this._queuePromise;
        const pending=this.runTransfers();
        this._queuePromise=pending;
        const reset=()=>{if(this._queuePromise===pending)this._queuePromise=null;};
        pending.then(reset,reset);return pending;
    }

    async runTransfers() {
        if (this._clearSyncPending) return;
        if (this.queueRunning) return;
        this.queueRunning = true;
        try {
            let task;
            while (!this._bindingInvalid && !this._forgetting && (task = this.transfers.find(t => t.state === 'waiting' && t.room === this.currentRoom))) {
                this.activeTransfer = task; this.isUploading = true; task.state = 'preparing'; this.renderTransfers();
                try {
                    const result = await this.uploadFile(task.file, { ...task.options, task });
                    if(!result?.success)throw new Error(result?.error || '传输未完成');
                    if (!['paused','cancelled'].includes(task.state)) {
                        task.state = 'uploaded'; task.result = result; task.offset = task.payload ? task.payload.size : task.file.size;
                        if(await this.saveTransfer(task,true)===false)task.error='已提交，本地任务清理未完成';
                        // A local cleanup failure must not turn a confirmed receipt into a retry.
                        try {await this.discardPreparation(task);}catch(_){task.error='已提交，密文缓存清理未完成';}
                        task.file = null; task.payload = null;
                    }
                } catch (error) {
                    if (!['paused','cancelled'].includes(task.state)) {
                        const storage = task.state==='preparing' && ['QuotaExceededError','TimeoutError','SecurityError','NotAllowedError'].includes(error.name);
                        task.state = task.smallUncertain ? 'uncertain' : 'failed';
                        task.error = storage ? '浏览器存储不可用，尚未提交。请检查站点权限或可用空间' : error.message || '传输失败，请重试';
                    }
                    await this.saveTransfer(task);
                    if(task.state==='cancelled')await this.discardPreparation(task);
                    if(task.state==='failed' || task.state==='uncertain')this.setKeyState('error',task.error);
                } finally { if(task.finish) {task.finish(task.result || {success:false,error:task.error || '传输已暂停或取消'});task.finish=null;} this.activeTransfer = null; this.currentUpload = null; this.isUploading = false; this.renderTransfers(); }
            }
        } finally { this.queueRunning = false; }
    }

    async transferAction(id, action) {
        const task = (this.transfers || []).find(t => t.id === id); if (!task) return;
        if (['resume','retry','restart'].includes(action)) {
            if (this._clearSyncPending) return;
            if (this._bindingInvalid || this._forgetting || this._roomEntryBusy || this.roomMode==='e2ee-v1' && !this.hasBoundKey()) return this.showNotification('请先解锁房间','warning');
            if ((task.roomInstance || null)!==(this.roomInstance || null)) return this.showNotification('此任务属于其他房间实例','warning');
            if (task.room !== this.currentRoom) return this.showNotification('请先进入任务所属房间 ' + task.room, 'warning');
            if (this.activeTransfer === task) return;
            if (task.restartRequired) {
                if (action !== 'restart' || !task.payload || !['failed','paused','restored'].includes(task.state)) return;
                // Explicit user restart only: keep prepared bytes and metadata, not the stale server task.
                task.uploadId = null; task.offset = 0; task.restartRequired = false;
            } else if (action === 'restart') return;
            task.state = 'waiting'; task.error = ''; await this.saveTransfer(task); this.renderTransfers(); this.pumpTransfers(); return;
        }
        if (action === 'pause' || action === 'cancel' || action === 'remove') {
            task.state = action === 'pause' ? 'paused' : 'cancelled';
            if (action === 'pause' && task.payload && task.payload.size <= 4*1024*1024) task.error = '继续时先核对回执，仅在未提交时用同一标识重试';
            if (task.controller) task.controller.abort();
            if (task.xhr) task.xhr.abort();
            if (action !== 'pause' && task.uploadId) this.resumableRequest(task, 'cancel').catch(() => {});
            await this.saveTransfer(task, action !== 'pause');
            if (action !== 'pause') {
                if(task.preparing)await task.preparing.catch(()=>{});
                await this.discardPreparation(task); task.file = null; task.payload = null;
                if(task.finish){task.finish({success:false,error:'传输已取消'});task.finish=null;}
            }
            if (action === 'remove') this.transfers = this.transfers.filter(t => t !== task);
            this.renderTransfers();
        }
    }

    async withTaskTimeout(operation,onTimeout) {
        let timer;
        try {
            return await Promise.race([operation,new Promise((_,reject)=>{
                timer=setTimeout(()=>{
                    reject(new Error('读取或保存传输任务超时，请检查浏览器存储'));
                    try {onTimeout?.();} catch(_) {} // already committed
                },2500);
            })]);
        } finally {clearTimeout(timer);}
    }

    async transferDatabase() {
        if (!window.indexedDB) throw new Error('本地存储不可用');
        if(this._transferDB)return this._transferDB;
        const pending=this.withTaskTimeout(new Promise((resolve,reject) => {
            const request = indexedDB.open('cipheroom-transfer-v1', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('tasks', {keyPath:'id'});
            request.onsuccess=()=>{
                const db=request.result;
                if(this._transferDB!==pending){db.close();return;}
                db.onversionchange=()=>{db.close();if(this._transferDB===pending)this._transferDB=null;};
                resolve(db);
            };
            request.onerror=()=>reject(request.error);
        }));
        this._transferDB=pending;
        try {return await pending;}
        catch(e){if(this._transferDB===pending)this._transferDB=null;throw e;}
    }

    sealedFields(desc,instance) {
        return {encrypted:'true',envelopeVersion:'1',room_instance:instance,originalName:'encrypted.bin',originalType:'application/octet-stream',originalSize:String(desc.size),fileEnvelope:JSON.stringify(desc)};
    }

    sessionBytes(task) {
        const {payload,sessionCipher}=task;
        if(payload?.format!==window.CipheroomStream.format || payload.count!==1 || !Number.isSafeInteger(payload.size) || payload.size<17 || payload.size>1048576+17 ||
            typeof sessionCipher!=='string' || sessionCipher.length!==4*Math.ceil(payload.size/3))throw new Error('标签页中的密文不完整，请重新选择文件');
        const raw=atob(sessionCipher);
        if(raw.length!==payload.size)throw new Error('标签页中的密文长度不匹配，请重新选择文件');
        return Uint8Array.from(raw,c=>c.charCodeAt(0));
    }

    async saveTransfer(task, remove = false) {
        if (['cancelled','uploaded','expired'].includes(task.state)) remove = true;
        if (!task.payload && !remove) return;
        try {
            const record={id:task.id,name:task.fields?.fileEnvelope?'encrypted.bin':task.name,room:task.room,roomInstance:task.roomInstance,clientId:task.clientId,payload:task.payload,fields:task.fields,uploadId:task.uploadId,offset:task.offset,options:task.fields?.fileEnvelope?{}:task.options,smallUncertain:task.smallUncertain,requestId:task.requestId,firstSubmittedAt:task.firstSubmittedAt,receiptConflict:task.receiptConflict,restartRequired:!!task.restartRequired};
            if(task.tabOnly) {
                const k='cipheroom:transfer:v1:'+task.id;
                if(remove)sessionStorage.removeItem(k);
                else {
                    if(!task.fields?.fileEnvelope || !task.sessionCipher || !task.requestId)throw new Error('没有可保存的加密任务');
                    sessionStorage.setItem(k,JSON.stringify({...record,sessionCipher:task.sessionCipher}));
                }
                task.persisted=!remove;
                return true;
            }
            const db = await this.transferDatabase();
            const tx=db.transaction('tasks','readwrite');
            await this.withTaskTimeout(new Promise((resolve,reject) => {
                const store = tx.objectStore('tasks');
                if (remove) store.delete(task.id);
                else store.put(record);
                tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
            }),()=>tx.abort()); task.persisted = !remove;return true;
        } catch (_) { task.persisted = false;return false; }
    }

    async restoreTransfers() {
        this.ensureTransferUI();
        const rows=[];
        try {
            const prefix='cipheroom:transfer:v1:';
            for(const k of Object.keys(sessionStorage).filter(k=>k.startsWith(prefix))) {
                try {
                    const row=JSON.parse(sessionStorage.getItem(k));
                    if(!/^task-[0-9a-f]{48}$/.test(row.id) || k!==prefix+row.id || !/^[0-9a-f]{48}$/.test(row.requestId) ||
                        !/^[0-9a-f]{32}$/.test(row.roomInstance) || !row.room || !row.clientId || row.uploadId ||
                        row.fields?.fileEnvelope!==JSON.stringify(row.payload) || row.fields.room_instance!==row.roomInstance)throw new Error();
                    this.sessionBytes(row);
                    rows.push({id:row.id,room:row.room,clientId:row.clientId,roomInstance:row.roomInstance,requestId:row.requestId,
                        payload:row.payload,fields:this.sealedFields(row.payload,row.roomInstance),name:'encrypted.bin',options:{},offset:0,
                        firstSubmittedAt:row.firstSubmittedAt,smallUncertain:row.smallUncertain,receiptConflict:row.receiptConflict,
                        tabOnly:true,sessionCipher:row.sessionCipher});
                } catch(_) {this.showNotification('标签页传输任务不完整，请核对历史记录','warning');}
            }
        } catch(_) {}
        // A blocked persistent store must not hide the independent tab journal.
        if(rows.length)await this.restoreTransferRows(rows);
        const known=new Set(this.transfers.map(t=>t.id));
        this._transferReadFailed=false;
        let saved;
        try {
            const db=await this.transferDatabase();
            const tx=db.transaction('tasks');
            saved=await this.withTaskTimeout(new Promise((resolve,reject)=>{
                const r=tx.objectStore('tasks').getAll();
                r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
                tx.onabort=()=>reject(tx.error);
            }),()=>tx.abort());
        } catch (_) {
            this._transferReadFailed=true;
            this.showNotification('未能读取本机传输任务，请检查浏览器存储后刷新','warning');
            return;
        }
        await this.restoreTransferRows(saved.filter(row=>!known.has(row.id)));
    }

    async restoreTransferRows(rows) {
        for (const row of rows) if (!this.transfers.some(t => t.id === row.id)) {
            if(row.fields?.fileEnvelope && row.room===this.currentRoom && row.roomInstance===this.roomInstance && window.encryption.roomKey) {
                try {row.name=(await window.CipheroomStream.openMetadata(row.payload,window.encryption)).name;}catch(_){row.name='加密文件';}
            }
            this.transfers.push({...row,state:'restored',persisted:true});
        }
        await this.expireTransfers();
        this.renderTransfers();
    }

    async expireTransfers() {
        for(const task of this.transfers || []) {
            if(task.firstSubmittedAt && Date.now()-task.firstSubmittedAt>=3600000 && task.payload && task.payload.size<=4*1024*1024 && task!==this.activeTransfer) {
                task.state='expired';await this.discardPreparation(task);task.payload=null;task.file=null;task.error='请核对记录后重新选择文件发起新操作';await this.saveTransfer(task,true);
            }
        }
    }

    checkTransfer(task) {
        if (this._bindingInvalid || this._forgetting || (task.roomInstance || null)!==(this.roomInstance || null))throw new Error('房间已切换');
        if (this.roomMode==='e2ee-v1' && (!this.hasBoundKey() || task.payload && !task.fields?.fileEnvelope))throw new Error('请先解锁房间，或重新选择文件加密');
        if (task.room !== this.currentRoom) { task.state = 'paused'; throw new Error('房间已切换'); }
        if (['paused','cancelled'].includes(task.state)) throw new Error('传输已停止');
    }

    async resumableRequest(task, action, extra = {}, blob) {
        const body = new FormData();
        for (const [key,value] of Object.entries({action,room:task.room,client_id:task.clientId || this.clientId || '',...(task.roomInstance?{room_instance:task.roomInstance}:{}),...(task.uploadId ? {upload_id:task.uploadId} : {}),...extra})) body.append(key,value);
        if (blob) body.append('file',blob,'chunk');
        const controller = new AbortController(); task.controller = controller;
        try {
            const response = await fetch(this.getApiUrl('resumable-upload.php'), {method:'POST',body,signal:controller.signal});
            const result = await response.json();
            if (!response.ok || !result.success) {
                // A missing/cancelled server task cannot be resumed. Never restart it automatically.
                if ([404,410].includes(response.status) && ['status','chunk','complete'].includes(action) &&
                    this.transfers.includes(task) && task.room === this.currentRoom && !['paused','cancelled'].includes(task.state)) {
                    task.restartRequired = true;
                }
                throw new Error(result.error || '续传请求失败 HTTP ' + response.status);
            }
            return result.data;
        } finally { if (task.controller === controller) task.controller = null; }
    }

    async discardPreparation(task) {
        if(task.tabOnly){task.sessionCipher=null;return;}
        if(task.payload?.format==='cipheroom-secretstream-v1')await window.CipheroomStream.remove(task.payload.id);
    }

    async readPayloadSlice(task,start,end) {
        this.checkTransfer(task);
        if(task.tabOnly)return new Blob([this.sessionBytes(task).subarray(start,end)],{type:'application/octet-stream'});
        if(task.payload?.format==='cipheroom-secretstream-v1')return window.CipheroomStream.readSlice(task.payload,start,end);
        if(this.roomMode==='e2ee-v1' || !(task.payload instanceof Blob))throw new Error('文件准备记录不可用，请重新选择文件');
        return task.payload.slice(start,end,task.payload.type);
    }

    async transmitPayload(task) {
        this.checkTransfer(task); task.state = 'uploading'; this.renderTransfers();
        if(task.fields?.fileEnvelope)this.setKeyState('uploading');
        if (task.payload.size <= 4 * 1024 * 1024) {
            if(task.receiptConflict)throw new Error('上传标识冲突；已停止重试，请核对后发起新操作');
            const expired=()=>task.firstSubmittedAt && Date.now()-task.firstSubmittedAt>=3600000;
            if(expired())throw new Error('本次上传已超过一小时，不再重发；请核对记录后重新选择文件发起新操作');
            if(!task.requestId && task.smallUncertain)throw new Error('旧版上传结果未决，缺少回执标识；请核对记录，不会自动重传');
            if(!task.requestId)task.requestId=this.requestId();
            const receipt=async()=>{
                const state=await this.requestStatus(task,'upload');
                if(!state || !['committed','removed','missing'].includes(state.state))throw new Error('上传结果仍在确认，请保留任务后重试');
                if(state.state==='removed') {task.state='cancelled';await this.saveTransfer(task,true);throw new Error('上传记录已撤回或清空，不会重新上传');}
                return state.state==='committed'?{success:true,data:state.result}:null;
            };
            if(task.smallUncertain) {
                const found=await receipt();if(found)return found;
                this.checkTransfer(task);if(expired())throw new Error('回执已超过一小时，请核对后发起新操作');
            }
            task.firstSubmittedAt=task.firstSubmittedAt || Date.now();task.smallUncertain=true;
            await this.saveTransfer(task);
            if(task.fields.fileEnvelope && !task.persisted)throw new Error('无法保存回执标识，尚未提交');
            this.checkTransfer(task);
            const form = new FormData(); for (const [key,value] of Object.entries(task.fields)) form.append(key,value);
            form.append('room',task.room);form.append('client_id',task.clientId || this.clientId);form.append('request_id',task.requestId);
            const body=await this.readPayloadSlice(task,0,task.payload.size);this.checkTransfer(task);
            form.append('file',body,task.fields.fileEnvelope?'encrypted.bin':task.payload.name || task.name);
            try {
                const data=await new Promise((resolve,reject)=>{
                    const xhr=new XMLHttpRequest();task.xhr=xhr;this.currentUpload=xhr;
                    xhr.upload.onprogress=e=>{if(e.lengthComputable && task.payload && task.state==='uploading'){task.offset=Math.min(task.payload.size,task.payload.size*e.loaded/e.total);this.renderTransfers();}};
                    xhr.onload=()=>{try {const r=JSON.parse(xhr.responseText);if(xhr.status>=200 && xhr.status<300 && r.success)resolve(r.data);else {const error=new Error(r.error || '上传结果正在确认');error.status=xhr.status;reject(error);}}catch(error){reject(error);}};
                    xhr.onerror=xhr.ontimeout=()=>reject(new Error('网络中断，正在确认上传结果'));
                    xhr.onabort=()=>reject(new Error('上传已停止，服务器可能已收到；继续时先核对回执'));
                    xhr.open('POST',this.getApiUrl('upload.php'));xhr.timeout=30000;xhr.send(form);
                });
                if(data && data.request_state==='removed') {task.state='cancelled';await this.saveTransfer(task,true);throw new Error('上传记录已撤回或清空，不会重建');}
                task.smallUncertain=false;return {success:true,data};
            } catch(error) {
                if(error.status===409) {task.receiptConflict=true;throw new Error('上传标识冲突；已停止重试，请核对记录');}
                if(['paused','cancelled'].includes(task.state))throw error;
                const found=await receipt();if(found){task.smallUncertain=false;return found;}
                throw new Error('正在确认上传结果；可继续用同一标识安全重试');
            } finally {task.xhr=null;}
        }
        let state;
        if (task.uploadId) state = await this.resumableRequest(task,'status');
        else {
            state = await this.resumableRequest(task,'init',{...task.fields,...(task.requestId?{request_id:task.requestId}:{}),size:task.payload.size,file_name:task.fields.fileEnvelope?'encrypted.bin':task.payload.name || task.name,file_type:task.payload.type || 'application/octet-stream'});
            task.uploadId = state.upload_id; await this.saveTransfer(task);
            if(task.fields.fileEnvelope && !task.persisted)throw new Error('无法保存续传标识，尚未上传');
        }
        this.checkTransfer(task);
        if (state.complete) return {success:true,data:state.result};
        task.offset = Number(state.offset) || 0;
        while (task.offset < task.payload.size) {
            this.checkTransfer(task);
            const start=task.offset; const chunk=await this.readPayloadSlice(task,start,Math.min(task.payload.size,start+2*1024*1024));
            this.checkTransfer(task);
            const next=await this.resumableRequest(task,'chunk',{offset:start},chunk);
            if (!(Number(next.offset)>start && Number(next.offset)<=task.payload.size)) throw new Error('服务器返回无效断点');
            task.offset=Number(next.offset); await this.saveTransfer(task);this.renderTransfers();
        }
        this.checkTransfer(task);
        try { const data = await this.resumableRequest(task,'complete'); return {success:true,data}; }
        catch (error) {
            if (task.restartRequired || ['paused','cancelled'].includes(task.state)) throw error;
            const status = await this.resumableRequest(task,'status');
            if (status.complete) return {success:true,data:status.result};
            throw error;
        }
    }

    async uploadFile(file, options = {}) {
        if (!this.currentRoom || this._checkingKey || this._bindingInvalid || this._forgetting || this._roomEntryBusy || this.roomMode==='e2ee-v1' && !this.hasBoundKey()) return {success:false,error:'请先解锁房间'};
        if (this._clearSyncPending) return {success:false,error:'清空后正在同步房间，请稍候'};
        if (!options.task) {
            this.ensureTransferUI();
            const task={id:'task-'+this.requestId(),file,name:file.name,room:this.currentRoom,roomInstance:this.roomInstance,clientId:this.clientId,state:'waiting',offset:0,options};
            const done=new Promise(resolve=>{task.finish=resolve;});
            this.transfers.push(task);this.renderTransfers();this.pumpTransfers();
            return done;
        }
        const task=options.task;
        if(task.payload && this.roomMode==='e2ee-v1') {
            this.checkTransfer(task);
            task.name=(await window.CipheroomStream.openMetadata(task.payload,window.encryption)).name;
        }
        if(this.roomMode==='e2ee-v1' && !task.payload) {
            this.checkTransfer(task);
            const stream=window.CipheroomStream;
            if(!stream || !file)throw new Error('无法加密准备，请重新选择文件');
            if(stream.predictWireSize(file.size)>524288000)throw new Error('加密后超过 500 MiB 上限，请选择更小的文件');
            task.requestId=this.requestId();task.roomInstance=this.roomInstance;
            const controller=new AbortController();task.controller=controller;
            const meta=options.isVoice ? {voice:true,duration:Number(options.duration)||0} : {};
            this.setKeyState('preparing');
            try {
                let sessionCipher;
                task.preparing=stream.encryptToStore(file,window.encryption,this.requestId(),meta,{signal:controller.signal,onSessionCipher:bytes=>{sessionCipher=bytes;},onProgress:({loaded,total})=>{
                    task.error='加密 '+Math.floor(100*loaded/Math.max(1,total))+'%';this.renderTransfers();
                }});
                const desc=await task.preparing;
                if(controller.signal.aborted || desc.size>524288000 || task.state==='cancelled') {if(sessionCipher===undefined)await stream.remove(desc.id);throw new Error('加密已取消或超过上限');}
                if(sessionCipher!==undefined){task.tabOnly=true;task.sessionCipher=sessionCipher;}
                task.payload=desc;task.file=null;task.options={};task.error='';
                task.fields=this.sealedFields(desc,task.roomInstance);
                await this.saveTransfer(task);
                if(!task.persisted)throw new Error('无法持久保存上传任务，尚未提交，请检查存储空间');
            } finally {task.preparing=null;if(task.controller===controller)task.controller=null;}
        } else if (!task.payload) {
            const formData = new FormData();
            const voiceOptions = options || {};
            const isVoice = voiceOptions.isVoice === true;
            let encryptedFile = file;
            let originalName = file.name;
            const originalType = String(file.type || '').split(';', 1)[0].trim().toLowerCase();
            let originalSize = file.size;
            if (isVoice) {
                formData.append('isVoice', 'true');
                formData.append('voiceDuration', String(voiceOptions.duration || 0));
                formData.append('voiceMime', voiceOptions.mime || file.type || 'audio/webm');
            }
            if (this.roomMode === 'compat-v1') {
                formData.append('mode', 'compat-v1');
                formData.append('room_instance', task.roomInstance);
                formData.append('encrypted', 'false');
            } else if (file.size <= window.encryption.maxEncryptSize && window.encryption.isSupported && window.encryption.roomKey) {
                try {
                    encryptedFile = await window.encryption.encryptFile(file);
                    formData.append('encrypted', 'true');
                    formData.append('originalName', originalName);
                    formData.append('originalType', originalType);
                    formData.append('originalSize', originalSize.toString());
                } catch (encError) {
                    console.warn('文件加密失败，使用非加密方式:', encError);
                    formData.append('encrypted', 'false');
                }
            } else { formData.append('encrypted', 'false'); }
            if (encryptedFile && typeof encryptedFile === 'object' && 'encrypted' in encryptedFile) {
                if (encryptedFile.encrypted) { encryptedFile = encryptedFile.data || file; }
                else { formData.set('encrypted', 'false'); encryptedFile = encryptedFile.data || file; }
            }
            if (formData.get('encrypted') !== 'true' && encryptedFile instanceof Blob && encryptedFile.type !== originalType) {
                encryptedFile = new File([encryptedFile], encryptedFile.name || originalName, {type:originalType,lastModified:encryptedFile.lastModified || file.lastModified});
            }
            task.payload = encryptedFile; task.fields = Object.fromEntries(formData.entries());
            await this.saveTransfer(task);
        }
        this.checkTransfer(task);
        if(task.fields?.fileEnvelope && !task.persisted)throw new Error('任务未保存，暂不能上传');
        const result = await this.transmitPayload(task);
        if(task.fields?.fileEnvelope)this.updateEncryptionStatus();
        if (task.room === this.currentRoom && !['paused','cancelled'].includes(task.state)) {
            if (!this._ownMessageIds) this._ownMessageIds = new Set();
            if (result.data && result.data.id) this._ownMessageIds.add(result.data.id);
            this.loadHistory(true);
        }
        return result;
    }

    cancelUpload() {
        if (this.activeTransfer) this.transferAction(this.activeTransfer.id,'cancel');
    }
    // 显示上传进度

    showUploadProgress(percent) {

        const uploadArea = document.getElementById('uploadArea');

        const uploadProgress = document.getElementById('uploadProgress');

        const progressFill = document.getElementById('progressFill');

        const progressText = document.getElementById('progressText');



        uploadArea.style.display = 'none';

        uploadProgress.style.display = 'block';



        progressFill.style.width = percent + '%';

        progressText.textContent = Math.round(percent) + '%';

    }



    // 隐藏上传进度

    hideUploadProgress() {

        const uploadArea = document.getElementById('uploadArea');

        const uploadProgress = document.getElementById('uploadProgress');



        uploadArea.style.display = 'block';

        uploadProgress.style.display = 'none';

    }



    // 开始轮询

    setSyncStatus(text) {
        let status=document.getElementById('syncStatus');
        if(!status) {status=document.createElement('span');status.id='syncStatus';status.setAttribute('role','status');status.setAttribute('aria-live','polite');(document.querySelector('.history-header') || document.body).append(status);}
        if(status.textContent!==text)status.textContent=text;
    }

    requestSync(afterSend = false) {
        if(afterSend)this._fastSyncUntil=Date.now()+10000;
        this._activeSyncUntil=Date.now()+30000;
        this.startPolling(true);
    }

    startPolling(immediate = false) {
        this.stopPolling();
        if(this._forgetting || this._bindingInvalid || !this.currentRoom)return;
        if(document.hidden || navigator.onLine===false) {this.setSyncStatus(navigator.onLine===false?'离线，等待联网':'后台暂停同步');return;}
        const generation=this._pollGeneration;
        const schedule=delay=>{if(generation===this._pollGeneration)this.pollInterval=setTimeout(tick,delay);};
        const tick=async()=>{
            this.pollInterval=null;
            if(generation!==this._pollGeneration || !this.currentRoom || document.hidden || navigator.onLine===false)return;
            if(this._pollBusy || this._historyLoading) {schedule(2000);return;}
            this._pollBusy=true;
            const room=this.currentRoom, prev=this.lastMessageId;
            try {
                if(this._clearSyncPending)await this.syncClearedRoom();
                else {
                    this.setSyncStatus('同步中…');
                    const appended=await this.loadHistory();
                    if(room!==this.currentRoom || this._bindingInvalid || generation!==this._pollGeneration)return;
                    if(this._historyFailed) {
                        this._syncFailures=(this._syncFailures||0)+1;
                        this.setSyncStatus(navigator.onLine===false?'离线，等待联网':'同步暂不可用，稍后重试');
                    } else {
                        this._syncFailures=0;this.setSyncStatus('已同步');
                        this._noUpdateStreak=(appended>0 || this.lastMessageId>prev)?0:(this._noUpdateStreak||0)+1;
                    }
                    await this.expireTransfers();
                    const record=this.messageUncertain;
                    if(record && !record.blocked && this.pendingIsCurrent(record) && (!record.nextCheckAt || Date.now()>=record.nextCheckAt))await this.confirmPendingMessage(record);
                }
            } catch (_) {this._syncFailures=(this._syncFailures||0)+1;this.setSyncStatus('同步暂不可用，稍后重试');}
            finally {
                this._pollBusy=false;
                const now=Date.now(), streak=this._noUpdateStreak||0;
                const delay=this._syncFailures?Math.min(12000,2000*2**Math.min(3,this._syncFailures-1)):
                    now<(this._fastSyncUntil||0)?1000:now<(this._activeSyncUntil||0)?2000:streak>=10?12000:streak>=5?8000:streak>=2?4000:2000;
                this._pollDelay=delay;schedule(delay);
            }
        };
        schedule(immediate?0:2000);
    }

    stopPolling() {
        this._pollGeneration=(this._pollGeneration||0)+1;
        if(this.pollInterval)clearTimeout(this.pollInterval);
        this.pollInterval=null;
    }



    // 加载历史记录

    loadHistory(force = false, clearSync = false) {
        if (this._bindingInvalid || this._forgetting || this._clearSyncPending && !clearSync) return Promise.resolve(0);
        if (this._historyPromise) return this._historyPromise;
        const pending = this._loadHistory(force);
        this._historyPromise = pending;
        pending.finally(() => { if (this._historyPromise === pending) this._historyPromise = null; });
        return pending;
    }

    async _loadHistory(force = false) {

        if (!this.currentRoom) {
            return 0;
        }



        const historyRoom = this.currentRoom;
        const historyGeneration = this._historyGeneration || 0;
        const knownLast = typeof this.lastMessageId === 'number' ? this.lastMessageId : 0;
        const effectiveAfter = knownLast;
        if (this._historyLoading) return 0;
        this._historyLoading = true;
        try {

            const params = this.roomParams();
            // 轻微回退一条，避免基线/轮询竞态导致新消息被跳过
            params.set('after', String(Math.max(0, effectiveAfter - 1)));
            params.set('clear_check', '1');

            if (this.clientId) {

                params.set('client_id', this.clientId);

            }

            let result = {success:true,data:await this.requestJSON(`${this.getApiUrl('get-history.php')}?${params.toString()}`)};
            if (historyRoom !== this.currentRoom || historyGeneration !== (this._historyGeneration || 0)) { this._historyLoading=false;return 0; }
            const clearId = result.data && result.data.room_info && result.data.room_info.clear_id;
            if (result.success && clearId && String(clearId) !== this.lastClearId && effectiveAfter > 0) {
                // IDs may restart after a clear; the old cursor can omit the first new rows.
                params.set('after', '0');
                result = {success:true,data:await this.requestJSON(`${this.getApiUrl('get-history.php')}?${params.toString()}`)};
            }



            if (historyRoom !== this.currentRoom || historyGeneration !== (this._historyGeneration || 0)) { this._historyLoading=false;return 0; }
            if (result.success) {

                // ignore server baseline here to avoid skipping messages across devices
                if(!this.checkRoomBinding(result.data)){this._historyLoading=false;return 0;}

                if (result.data && Object.prototype.hasOwnProperty.call(result.data, 'encryption')) {

                    await this.syncEncryptionState(result.data.encryption);

                } else {

                    await this.syncEncryptionState(null);

                }



                if (historyRoom !== this.currentRoom || historyGeneration !== (this._historyGeneration || 0)) { this._historyLoading=false;return 0; }
                const history = (result.data && result.data.history) || [];
                if(this._checkingKey && this.roomMode==='e2ee-v1') {
                    const authenticated=await this.verifyHistoryKey(history);
                    if(this._forgetting || historyGeneration!==(this._historyGeneration||0)){this._historyLoading=false;return 0;}
                    this._checkingKey=false;
                    if(!authenticated) {
                        window.encryption.clearKey();
                        this.showNotification('密钥无法解开此房间的记录，请核对邀请','error');
                    }
                    this.updateEncryptionStatus();
                    if(authenticated)await this.restorePendingMessage();
                }

                // Detect remote clears via clear_id and reset UI as needed
                try {
                    const roomInfo = result.data && result.data.room_info ? result.data.room_info : null;
                    const serverClearId = roomInfo && roomInfo.clear_id ? String(roomInfo.clear_id) : null;
                    if (serverClearId) {
                        if (this.lastClearId !== serverClearId) {
                            // Includes the first observed clear: stale DOM must not survive it.
                            this.lastClearId = serverClearId;
                            this.lastMessageId = 0;
                            this.clearHistoryDisplay();
                            if (this.voiceCache && typeof this.voiceCache.clear === 'function') {
                                this.voiceCache.clear();
                            }
                        }
                    }
                } catch (_) { /* noop */ }



                // 检查是否有新消息或强制刷新

                if (history.length > 0 || force) {

                    const appendedCount = await this.displayHistory(history);



                    // 更新最后消息ID

                    if (history.length > 0) {

                        this.lastMessageId = Math.max(...history.map(item => item.id));

                    }

                }



                // 更新统计信息

                this.updateStats(result.data);
                this._historySyncedGeneration = historyGeneration;
                this._historyFailed=false;this.setSyncStatus('已同步');
                this._historyLoading = false;
                return (typeof appendedCount === 'number') ? appendedCount : history.length;
            } else {
                this._historyFailed=true;this.setSyncStatus('同步暂不可用，稍后重试');
                console.error('加载历史记录失败:', result.error);
                this._historyLoading = false;
                return 0;
            }

        } catch (error) {

            if (historyRoom === this.currentRoom && historyGeneration === (this._historyGeneration || 0) && this.bindingError(error.message)) {
                this._historyLoading = false;
                return 0;
            }
            if(historyRoom===this.currentRoom) {this._historyFailed=true;this.setSyncStatus(navigator.onLine===false?'离线，等待联网':'同步暂不可用，稍后重试');}
            console.error('Load history error:', error);
            this._historyLoading = false;
            return 0;
        }
    }



    // 显示历史记录

    async displayHistory(history) {
        const displayRoom=this.currentRoom;

        const historyList = document.getElementById('historyList');
        let appended = 0;
        const wasNearBottom = (typeof this.isNearBottom === 'function') ? this.isNearBottom(historyList) : true;



        // 如果是首次加载，清空现有内容

        if (this.lastMessageId === 0) {

            historyList.innerHTML = '';

        }



        for (const item of history) {

            const existingItem = document.querySelector(`[data-id="${item.id}"]`);

            if (existingItem) {

                continue; // 跳过已存在的项目

            }



            const historyItem = document.createElement('div');

            // 判断是否为自己发送的消息
            const isOwn = this._ownMessageIds && this._ownMessageIds.has(item.id);
            const ownerClass = isOwn ? 'own' : 'other';

            // 调试信息：语音消息位置问题
            if (item.type === 'voice') {
                console.log('Voice message positioning debug:', {
                    messageId: item.id,
                    isOwn: isOwn,
                    ownerClass: ownerClass,
                    _ownMessageIds: this._ownMessageIds ? Array.from(this._ownMessageIds) : null,
                    hasMessageId: this._ownMessageIds ? this._ownMessageIds.has(item.id) : false
                });
            }

            // 标注类型以匹配样式（.history-item.message / .history-item.file / .history-item.voice）
            let typeClass = 'file'; // 默认为file
            if (item.type === 'message') {
                typeClass = 'message';
            } else if (item.type === 'voice') {
                typeClass = 'voice';
            }
            historyItem.className = 'history-item ' + typeClass + ' ' + ownerClass;

            historyItem.setAttribute('data-id', item.id);



            if (item.type === 'message') {

                await this.renderMessage(historyItem, item);

            } else if (item.type === 'file' || item.type === 'voice') {

                await this.renderFile(historyItem, item);

            }



            if(displayRoom!==this.currentRoom)return 0;
            historyList.appendChild(historyItem);
            appended++;

        }



        // 滚动到底部
        // Only scroll when user near bottom or after local send
        // Only scroll or show toast based on position/state
        if (appended > 0) { if (wasNearBottom || this._justSent) { this.scrollToBottom(); if (this.hideNewMsgToast) this.hideNewMsgToast(); } else { if (this.showNewMsgToast) this.showNewMsgToast(appended); } }
        this._justSent = false;
        return appended;

    }

    async renderMessage(container, item) {
        if(this.roomMode==='e2ee-v1' && !window.encryption.roomKey) {
            container.innerHTML='<div class="message-bubble"><div class="bubble-content">已锁定 · 加密消息</div></div>';return;
        }

        try {

            const decryptedContent = await window.encryption.decryptMessage(item.content);

            const isEncrypted = item.content.encrypted === true;



            container.innerHTML = `

                <div class="message-bubble">

                    <div class="bubble-content message-content" dir="auto">

                        ${this.linkifyText(decryptedContent)}

                    </div>

                </div>

                <div class="message-meta">

                    <span class="message-time">${this.formatTime(item.timestamp)}</span>

                    <span class="message-encryption ${isEncrypted ? 'encrypted' : ''}">

                        <svg class="icon" viewBox="0 0 24 24" fill="currentColor">

                            <path d="${isEncrypted ? 'M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z' : 'M19,20H5V4H7V7H17V4H19M12,2A1,1 0 0,1 13,3A1,1 0 0,1 12,4A1,1 0 0,1 11,3A1,1 0 0,1 12,2M19,2H14.82C14.4,0.84 13.3,0 12,0C10.7,0 9.6,0.84 9.18,2H5A2,2 0 0,0 3,4V20A2,2 0 0,0 5,22H19A2,2 0 0,0 21,20V4A2,2 0 0,0 19,2Z'}"/>

                        </svg>

                        ${isEncrypted ? '已加密' : '未加密'}

                    </span>

                </div>

            `;
            this.copyMessageButton(container, decryptedContent);

        } catch (error) {

            if(this.roomMode==='e2ee-v1')this.setKeyState('error','消息解密失败，请检查邀请');

            container.innerHTML = `

                <div class="message-bubble">

                    <div class="bubble-content message-content" dir="auto">

                        <em>消息解密失败</em>

                    </div>

                </div>

                <div class="message-meta">

                    <span class="message-time">${this.formatTime(item.timestamp)}</span>

                    <span class="message-encryption">

                        <svg class="icon" viewBox="0 0 24 24" fill="currentColor">

                            <path d="M12,2C13.1,2 14,2.9 14,4C14,5.1 13.1,6 12,6C10.9,6 10,5.1 10,4C10,2.9 10.9,2 12,2M21,9V7L15,1H5C3.89,1 3,1.89 3,3V21A2,2 0 0,0 5,23H19A2,2 0 0,0 21,21V9M19,9H14V4H5V21H19V9Z"/>

                        </svg>

                        错误

                    </span>

                </div>

            `;

        }

    }



    // 渲染文件

    async renderFile(container, item) {

        const fileInfo = typeof item.content==='string'?JSON.parse(item.content):{...item.content};
        const fileRoom = this.currentRoom;
        if(this.roomMode==='e2ee-v1' || fileInfo.fileEnvelope) {
            if(!window.encryption.roomKey){container.innerHTML='<div class="message-bubble"><div class="bubble-content">已锁定 · 加密文件</div></div>';return;}
            try {
                const meta=await window.CipheroomStream.openMetadata(fileInfo.fileEnvelope,window.encryption);
                Object.assign(fileInfo,{name:meta.name,type:meta.type,mime:meta.type,size:meta.plainBytes,voice:meta.voice===true,duration:meta.duration,encrypted:true});
                if(fileInfo.voice){container.classList.remove('file');container.classList.add('voice');}
            } catch(_) {container.innerHTML='<div class="message-bubble"><div class="bubble-content">文件信息解密失败</div></div>';this.setKeyState('error','文件信息解密失败');return;}
        }



        // 注意：不要在这里重新设置className，因为它已经在displayHistory中设置了
        // 包含了正确的own/other类名



        if (fileInfo && fileInfo.voice) {

            // 改进的时长处理，包含容错逻辑
            let duration = 0;
            if (fileInfo.duration !== undefined && fileInfo.duration !== null) {
                duration = Number(fileInfo.duration);
                if (isNaN(duration) || duration < 0) {
                    duration = 0;
                }
            }
            const durationLabel = this.formatVoiceDuration(duration);

            container.innerHTML = `

                <div class="message-bubble">

                    <div class="bubble-content voice-content">

                        <div class="file-bubble-content">

                            <svg class="file-bubble-icon" viewBox="0 0 24 24" fill="currentColor">

                                <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 8a1 1 0 0 0-1 1v1a7 7 0 0 0 6 6.92V22h2v-2.08A7 7 0 0 0 20 13v-1a1 1 0 0 0-1-1h-1v2a6 6 0 1 1-12 0v-2Z"/>

                            </svg>

                            <div class="file-bubble-info">

                                <div class="file-bubble-name">${this.escapeHtml(this.getVoiceDisplayName(fileInfo))}</div>

                                <div class="file-bubble-size">${durationLabel || '00:00'}</div>

                            </div>

                        </div>

                        <div class="bubble-actions">

                            <button type="button" class="voice-play-btn btn-secondary" data-filename="${this.escapeHtml(fileInfo.filename || '')}" data-name="${this.escapeHtml(fileInfo.name || 'voice.webm')}" data-encrypted="${fileInfo.encrypted ? 'true' : 'false'}" data-mime="${this.escapeHtml(fileInfo.mime || fileInfo.type || 'audio/webm')}">
                                <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M8,5.14V19.14L19,12.14L8,5.14Z"/>
                                </svg>
                                播放
                            </button>

                            <audio class="voice-audio" style="display:none" controls></audio>

                        </div>

                    </div>

                </div>

                <div class="message-meta">

                    <span class="message-time">${this.formatTime(item.timestamp)}</span>

                    <span class="message-encryption ${fileInfo.encrypted ? 'encrypted' : ''}">

                        <svg class="icon" viewBox="0 0 24 24" fill="currentColor">

                            <path d="${fileInfo.encrypted ? 'M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z' : 'M19,20H5V4H7V7H17V4H19M12,2A1,1 0 0,1 13,3A1,1 0 0,1 12,4A1,1 0 0,1 11,3A1,1 0 0,1 12,2M19,2H14.82C14.4,0.84 13.3,0 12,0C10.7,0 9.6,0.84 9.18,2H5A2,2 0 0,0 3,4V20A2,2 0 0,0 5,22H19A2,2 0 0,0 21,20V4A2,2 0 0,0 19,2Z'}"/>

                        </svg>

                        ${fileInfo.encrypted ? '已加密' : '未加密'}

                    </span>

                </div>

            `;



            const playBtn = container.querySelector('.voice-play-btn');

            const audioEl = container.querySelector('.voice-audio');

            if (playBtn && audioEl) {

                playBtn.addEventListener('click', () => this.playVoiceMessage(playBtn, audioEl, fileInfo));

            }

            this.decorateFile(container, fileInfo, fileRoom);
            return;

        }



        container.innerHTML = `

            <div class="message-bubble">

                <div class="bubble-content file-content">

                    <div class="file-bubble-content">

                        <svg class="file-bubble-icon" viewBox="0 0 24 24" fill="currentColor">

                            <path d="M13,9V3.5L18.5,9M6,2C4.89,2 4,2.89 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6Z"/>

                        </svg>

                        <div class="file-bubble-info">

                            <div class="file-bubble-name">${this.escapeHtml(fileInfo.name)}</div>

                            <div class="file-bubble-size">${this.formatFileSize(fileInfo.size)}</div>

                        </div>

                    </div>

                    <div class="bubble-actions">

                        <button class="download-btn">

                            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">

                                <path d="M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z"/>

                            </svg>

                            下载

                        </button>

                    </div>

                </div>

            </div>

            <div class="message-meta">

                <span class="message-time">${this.formatTime(item.timestamp)}</span>

                <span class="message-encryption ${fileInfo.encrypted ? 'encrypted' : ''}">

                    <svg class="icon" viewBox="0 0 24 24" fill="currentColor">

                        <path d="${fileInfo.encrypted ? 'M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z' : 'M19,20H5V4H7V7H17V4H19M12,2A1,1 0 0,1 13,3A1,1 0 0,1 12,4A1,1 0 0,1 11,3A1,1 0 0,1 12,2M19,2H14.82C14.4,0.84 13.3,0 12,0C10.7,0 9.6,0.84 9.18,2H5A2,2 0 0,0 3,4V20A2,2 0 0,0 5,22H19A2,2 0 0,0 21,20V4A2,2 0 0,0 19,2Z'}"/>

                    </svg>

                    ${fileInfo.encrypted ? '已加密' : '未加密'}

                </span>

            </div>

        `;



        const downloadBtn = container.querySelector('.download-btn');

        if (downloadBtn) {

            downloadBtn.addEventListener('click', () => this.downloadFile(

                fileInfo.filename,

                fileInfo.name,

                !!fileInfo.encrypted, fileRoom, fileInfo

            ));

        }
        this.decorateFile(container, fileInfo, fileRoom);

    }



    async downloadFile(filename, originalName, isEncrypted, room = this.currentRoom, fileInfo) {
        if (room !== this.currentRoom) return;

        try {
            if(this.roomMode==='e2ee-v1' || fileInfo?.fileEnvelope) {
                this.showNotification('正在下载并解密…','info');
                const output=await this.streamFile(fileInfo,room,'save');
                if(this._forgetting || room!==this.currentRoom){await this.releaseOutput(output);return;}
                const a=document.createElement('a');output.url=URL.createObjectURL(output.blob);
                a.href=output.url;a.download=originalName || 'download';document.body.appendChild(a);a.click();a.remove();
                // Keep the OPFS backing file alive while the browser consumes its object URL.
                output.timer=setTimeout(()=>this.releaseOutput(output).catch(()=>{}),120000);
                this.showNotification('已解密，下载开始','success');return;
            }

            const url = this.downloadURL(room, filename);



            if (isEncrypted && window.encryption.isSupported && window.encryption.roomKey) {

                // 加密文件需要解密

                const response = await fetch(url, { cache: 'no-store' });

                if (!response.ok) {

                    throw new Error('下载失败');

                }



                const encryptedBuffer = await response.arrayBuffer();

                const encryptedBlob = new Blob([encryptedBuffer], { type: 'application/octet-stream' });

                const decryptedBlob = await window.encryption.decryptFile(encryptedBlob, originalName);

                if (!decryptedBlob) { throw new Error('解密失败'); }

                if(room!==this.currentRoom)return;
                const downloadUrl = URL.createObjectURL(decryptedBlob);
                if(!this.downloadUrls)this.downloadUrls=new Set();this.downloadUrls.add(downloadUrl);



            const a = document.createElement('a');
            a.href = downloadUrl;
            a.download = originalName || 'download';

                document.body.appendChild(a);

                a.click();

                document.body.removeChild(a);



                setTimeout(()=>{URL.revokeObjectURL(downloadUrl);if(this.downloadUrls)this.downloadUrls.delete(downloadUrl);},30000);

            } else {

                // 非加密文件直接下载

            const a = document.createElement('a');
            a.href = url;
            a.download = originalName;

                document.body.appendChild(a);

                a.click();

                document.body.removeChild(a);

            }



            this.showNotification('下载开始', 'success');

        } catch (error) {

            console.error('下载失败:', error);

            this.showNotification('操作失败: ' + (error && error.message ? error.message : String(error)), 'error');

        }

    }



    // 清空房间

    setClearSyncPending(pending) {
        this._clearSyncPending = pending;
        if (pending) {
            this._clearDisabledControls = [...document.querySelectorAll('#sendBtn, #fileInput, #voiceRecordBtn, #clearRoomBtn')].map(element => [element, element.disabled]);
            for (const [element] of this._clearDisabledControls) element.disabled = true;
        } else {
            for (const [element, disabled] of this._clearDisabledControls || []) element.disabled = disabled;
            this._clearDisabledControls = null;
        }
    }

    async syncClearedRoom() {
        if (this._clearSyncRunning) return false;
        this._clearSyncRunning = true;
        try {
            // Drain any pre-clear response before the authoritative post-clear GET.
            if (this._historyPromise) await this._historyPromise;
            await this.loadHistory(true, true);
            if (this._historySyncedGeneration === this._historyGeneration) {
                this.setClearSyncPending(false);
                this.messageStatus('房间同步完成，可以发送');
                return true;
            }
            this.messageStatus('清空后同步未完成，发送、上传和录音暂不可用。');
            const retry = document.createElement('button');
            retry.type = 'button'; retry.textContent = '重试房间同步';
            retry.onclick = () => this.syncClearedRoom();
            document.getElementById('messageSendStatus').append(retry);
            return false;
        } finally { this._clearSyncRunning = false; }
    }

    async clearRoom() {

        if (this._clearSyncPending || this._roomEntryBusy || this._forgetting) return;
        if (!this.currentRoom || this._bindingInvalid || this.roomMode==='e2ee-v1' && (this._checkingKey || !this.hasBoundKey())) {
            this.showNotification('请先进入并解锁房间', 'warning');
            return;
        }
        if (this.messageSending || this.messageUncertain || this.isUploading || this.queueRunning || this.voiceRecorder && this.voiceRecorder.state === 'recording') {
            this.showNotification('请先处理发送中的文字、录音或文件传输，再清空房间', 'warning');
            return;
        }

        if (!confirm('确定清空当前房间在所有设备上的文字、文件和语音记录吗？这不会删除已下载到设备的文件；房间内的清空操作不可撤销。')) {

            return;

        }



        this.setClearSyncPending(true);
        this._historyGeneration = (this._historyGeneration || 0) + 1;
        this.messageStatus('清空后正在同步房间，请稍候…');
        try {

            const response = await fetch(this.getApiUrl('clear-room.php'), {

                method: 'POST',

                headers: {

                    'Content-Type': 'application/json',

                },

                body: JSON.stringify({

                    room: this.currentRoom,
                    mode: this.roomMode,
                    room_instance: this.roomInstance || undefined,
                    client_id: this.clientId || ''
                })
            });

            const result = await response.json();



            if (result.success) {

                if (this._historyPromise) await this._historyPromise;

                this.clearHistoryDisplay();

                this.lastMessageId = 0;

                this.updateStats({ messageCount: 0, fileCount: 0, totalSize: 0 });

                if (this.voiceCache) {

                    this.voiceCache.clear();

                }

                if (await this.syncClearedRoom()) this.showNotification('房间已清空', 'success');

            } else {

                this.showNotification('操作失败: ' + (result.error || '清空失败'), 'error');
                await this.syncClearedRoom();

            }

        } catch (error) {

            console.error('清空房间失败:', error);

            // A lost POST response is not permission to re-POST; only refresh state.
            await this.syncClearedRoom();

            this.showNotification('操作失败: ' + (error && error.message ? error.message : String(error)), 'error');

        }

    }



    // 清空历史记录显示

    clearHistoryDisplay() {

        const historyList = document.getElementById('historyList');

        this.releaseMedia();
        historyList.innerHTML = '<div class="empty-state">暂无消息</div>';
        this.updateBatchDownload();

    }



    // 更新统计信息

    updateStats(data) {

        if (!data) return;



        const messageCount = data.messageCount || 0;

        const fileCount = data.fileCount || 0;

        const totalSize = data.totalSize || 0;



        document.getElementById('messageCount').textContent = messageCount;

        document.getElementById('fileCount').textContent = fileCount;

        document.getElementById('totalSize').textContent = this.formatFileSize(totalSize);

    }



    // 滚动到底部

    scrollToBottom() {

        const historyList = document.getElementById('historyList');

        if (!historyList) return;
        historyList.scrollTop = historyList.scrollHeight;

    }


    // Helper: is the history list near bottom (within 40px)
    isNearBottom(el) {
        if (!el) return true;
        return (el.scrollTop + el.clientHeight) >= (el.scrollHeight - 40);
    }



    // 格式化时间

    formatTime(timestamp) {

        const date = new Date(timestamp * 1000);

        const now = new Date();



        if (date.toDateString() === now.toDateString()) {

            // 今天，只显示时间

            return date.toLocaleTimeString('zh-CN', {

                hour: '2-digit',

                minute: '2-digit'

            });

        } else {

            // 其他日期，显示月日和时间

            return date.toLocaleString('zh-CN', {

                month: '2-digit',

                day: '2-digit',

                hour: '2-digit',

                minute: '2-digit'

            });

        }

    }



    // 格式化文件大小

    formatFileSize(bytes) {

        if (bytes === 0) return '0 B';

        const k = 1024;

        const sizes = ['B', 'KB', 'MB', 'GB'];

        const i = Math.floor(Math.log(bytes) / Math.log(k));

        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];

    }



    // HTML转义

    escapeHtml(text) {

        const div = document.createElement('div');

        div.textContent = text;

        return div.innerHTML;

    }

    // 将纯文本中的 URL 转成可点击链接（先转义再链接化）
    linkifyText(text) {
        const escaped = this.escapeHtml(text || '');
        const withBreaks = escaped.replace(/\r?\n/g, '<br>');
        const urlRe = /((https?:\/\/|www\.)[^\s<]+)/gi;
        return withBreaks.replace(urlRe, (m) => {
            let href = m;
            if (/^www\./i.test(href)) href = 'http://' + href;
            const safeHref = href.replace(/"/g, '&quot;');
            return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${m}</a>`;
        });
    }



    // 显示通知

    showNotification(message, type = 'info') {

        // 创建通知元素

        const notification = document.createElement('div');

        notification.className = `notification notification-${type}`;

        notification.setAttribute('role', type === 'error' ? 'alert' : 'status');
        notification.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
        notification.setAttribute('aria-atomic', 'true');

        notification.innerHTML = `

            <span class="notification-message">${this.escapeHtml(message)}</span>

            <button type="button" class="notification-close" aria-label="关闭通知">×</button>

        `;



        // 添加到页面

        let stack = document.getElementById('notificationStack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'notificationStack';
            stack.className = 'notification-stack';
            Object.assign(stack.style, {
                position: 'fixed', right: '16px', bottom: '16px', zIndex: '10000',
                display: 'flex', flexDirection: 'column', gap: '8px',
                maxWidth: 'calc(100vw - 32px)', pointerEvents: 'none'
            });
            document.body.appendChild(stack);
        }
        Object.assign(notification.style, { position: 'relative', inset: 'auto', pointerEvents: 'auto' });
        stack.appendChild(notification);



        // 绑定关闭事件

        const closeBtn = notification.querySelector('.notification-close');

        closeBtn.addEventListener('click', () => {

            notification.remove();

        });



        // 自动关闭

        setTimeout(() => {

            if (notification.parentNode) {

                notification.remove();

            }

        }, 5000);



        // 添加显示动画

        setTimeout(() => {

            notification.classList.add('show');

        }, 10);

    }



    // 显示模态框

    showModal(title, content) {

        document.getElementById('modalTitle').textContent = title;

        document.getElementById('modalBody').innerHTML = content;

        document.getElementById('modal').style.display = 'flex';

    }



    // 关闭模态框

    closeModal() {

        this._dropUpload?.abort();
        this.releaseMedia();
        document.getElementById('modal').style.display = 'none';
        document.getElementById('modalBody').replaceChildren();

    }

}



// 初始化应用

// ---- Enhanced API path detection helpers ----

SecureTransferApp.prototype.normalizeBasePath = function(p) {

    if (!p) return '/api/';

    try {

        if (/^https?:\/\//i.test(p)) {

            const u = new URL(p);

            p = u.pathname || '/api/';

        }

    } catch (_) { /* ignore */ }

    if (!p.startsWith('/')) p = '/' + p;

    if (!p.endsWith('/')) p += '/';

    return p;

};



SecureTransferApp.prototype.detectApiPathV2 = async function() {

    const path = window.location.pathname;

    console.log('检测API路径 - 当前路径:', path);



    // 允许通过查询参数覆盖（?api=/ts/api/ 或 ?apiBase=/ts/api/）

    try {

        const url = new URL(window.location.href);

        const override = url.searchParams.get('api') || url.searchParams.get('apiBase');

        if (override) {

            const normalized = this.normalizeBasePath(override);

            console.log('使用参数覆盖的API路径:', normalized);

            return normalized;

        }

    } catch (_) { /* ignore */ }



    // 候选路径集合

    const candidates = new Set();

    const parts = path.split('/').filter(Boolean);

    console.log('路径部分:', parts);

    if (parts.length > 0) {

        candidates.add(this.normalizeBasePath(`/${parts[0]}/api/`));

    }

    try {

        const relativeApi = new URL('api/', window.location.href);

        candidates.add(this.normalizeBasePath(relativeApi.pathname));

    } catch (_) { /* ignore */ }

    candidates.add('/api/');



    // 逐个验证：GET status-check -> GET server-info -> HEAD server-info

    for (const testPath of candidates) {

        console.log('测试API路径:', testPath);

        try {

            let resp = await fetch(testPath + 'status-check.php', { method: 'GET', cache: 'no-store' });

            if (resp.ok) {
                let valid = false;
                try {
                    const body = await resp.json();
                    valid = !!(body && body.success === true);
                } catch (_) {
                    valid = false;
                }
                if (valid) {
                    console.log('找到有效的API路径:', testPath);
                    return testPath;
                }
            }

            resp = await fetch(testPath + 'server-info.php', { method: 'GET', cache: 'no-store' });

            if (resp.ok) {
                let valid = false;
                try {
                    const body = await resp.json();
                    valid = !!(body && body.success === true);
                } catch (_) {
                    valid = false;
                }
                if (valid) {
                    console.log('找到有效的API路径:', testPath);
                    return testPath;
                }
            }

        } catch (e) {

            console.warn('路径校验失败:', testPath, e.message);

        }

    }



    // 全部失败：按目录结构回退

    if (parts.length > 0) {

        const fallback = this.normalizeBasePath(`/${parts[0]}/api/`);

        console.log('使用目录回退API路径:', fallback);

        return fallback;

    }

    console.log('使用默认API路径: /api/');

    return '/api/';

};



SecureTransferApp.prototype.initApiPathV2 = async function() {

    this.apiBasePath = await this.detectApiPathV2();

    console.log('最终API路径:', this.apiBasePath);

};



SecureTransferApp.prototype.initializeVoiceControls = function() {
    const recordBtn = document.getElementById('voiceRecordBtn');
    const cancelBtn = document.getElementById('cancelVoiceBtn');
    const indicator = document.getElementById('voiceIndicator');
    const timer = document.getElementById('voiceTimer');

    this.voiceElements = {
        recordBtn: recordBtn || null,
        cancelBtn: cancelBtn || null,
        indicator: indicator || null,
        timer: timer || null,
        initialLabel: recordBtn ? recordBtn.textContent.trim() : ''
    };

    if (!recordBtn || !indicator || !timer) {
        return;
    }

    if (recordBtn.dataset.voiceReady === 'true') {
        this.voiceElements.initialLabel = recordBtn.textContent.trim();
        this.voiceElements.recordBtn = recordBtn;
        this.voiceElements.cancelBtn = cancelBtn || null;
        this.voiceElements.indicator = indicator;
        this.voiceElements.timer = timer;
        return;
    }

    indicator.style.display = 'none';
    timer.textContent = '00:00';

    recordBtn.disabled = false;
    recordBtn.classList.remove('recording');

    if (!this.voiceSupported) {
        recordBtn.disabled = true;
        recordBtn.title = 'Voice recording is not supported in this browser';
        recordBtn.dataset.voiceReady = 'true';
        return;
    }

    recordBtn.title = '';
    recordBtn.dataset.voiceReady = 'true';
    recordBtn.addEventListener('click', () => {
        if (!this.voiceRecorder || this.voiceRecorder.state !== 'recording') {
            this.startVoiceRecording().catch((err) => {
                console.error('startVoiceRecording failed:', err);
                this.showNotification('语音录制失败: ' + (err && err.message ? err.message : String(err)), 'error');
            });
        } else {
            this.stopVoiceRecording(true);
        }
    });

    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => this.cancelVoiceRecording());
    }
};

SecureTransferApp.prototype.startVoiceRecording = async function() {
    if (this._clearSyncPending || this._forgetting || this._bindingInvalid || !this.currentRoom || this.roomMode==='e2ee-v1' && !window.encryption.roomKey) return;
    const recordingRoom=this.currentRoom,recordingInstance=this.roomInstance;
    if (!this.voiceSupported) {
        this.showNotification('当前浏览器不支持语音录制', 'warning');
        return;
    }

    if (this.voiceRecorder && this.voiceRecorder.state === 'recording') {
        return;
    }

    const elements = this.voiceElements || {};
    const recordBtn = elements.recordBtn || null;
    const indicator = elements.indicator || null;
    const timer = elements.timer || null;

    try {
        let activeStream;
        try {
            activeStream = this.voiceStream && this.voiceStream.active ? this.voiceStream : await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (permissionError) {
            if (permissionError.name === 'NotAllowedError') {
                this.showNotification('请允许访问麦克风以录制语音', 'error');
            } else if (permissionError.name === 'NotFoundError') {
                this.showNotification('未找到可用的麦克风设备', 'error');
            } else {
                this.showNotification('无法访问麦克风: ' + (permissionError.message || '未知错误'), 'error');
            }
            throw permissionError;
        }
        if(this._forgetting || this.currentRoom!==recordingRoom || this.roomInstance!==recordingInstance){activeStream.getTracks().forEach(track=>track.stop());return;}
        this.voiceStream = activeStream;

        const options = {};
        if (window.MediaRecorder && typeof MediaRecorder.isTypeSupported === 'function') {
            // 尝试多种音频格式，优先选择兼容性最好的
            const supportedTypes = [
                'audio/mp4',              // MP4音频 - 最广泛支持
                'audio/mpeg',             // MP3 - 广泛支持
                'audio/ogg;codecs=opus',  // OGG Opus - 高质量
                'audio/ogg',              // OGG - 较好支持
                'audio/webm;codecs=opus', // WebM Opus - 现代浏览器
                'audio/webm'              // WebM - 备选
            ];

            for (const type of supportedTypes) {
                if (MediaRecorder.isTypeSupported(type)) {
                    options.mimeType = type;
                    console.log('Using audio format:', type);
                    break;
                }
            }
        }

        const recorder = Object.keys(options).length > 0 ? new MediaRecorder(activeStream, options) : new MediaRecorder(activeStream);
        this.voiceRecorder = recorder;
        this.voiceChunks = [];
        this.voiceSendOnStop = true;

        recorder.addEventListener('dataavailable', (event) => {
            if (event.data && event.data.size > 0) {
                this.voiceChunks.push(event.data);
            }
        });

        recorder.addEventListener('stop', () => {
            this.handleVoiceRecorderStop().catch((err) => {
                console.error('handleVoiceRecorderStop failed:', err);
            });
        });

        recorder.addEventListener('error', (event) => {
            console.error('MediaRecorder error:', event.error || event);
            this.showNotification('录音设备错误: ' + ((event.error && event.error.message) ? event.error.message : '未知错误'), 'error');
            this.voiceSendOnStop = false;
            try {
                recorder.stop();
            } catch (_) {}
            this.voiceRecorder = null;
            this.voiceChunks = [];
            if (this.voiceRecordingTimer) {
                clearInterval(this.voiceRecordingTimer);
                this.voiceRecordingTimer = null;
            }
            this.cleanupVoiceStream();
            this.resetVoiceUI();
        });

        this.voiceRecordingStart = Date.now();
        if (this.voiceRecordingTimer) {
            clearInterval(this.voiceRecordingTimer);
        }
        this.voiceRecordingTimer = setInterval(() => this.updateVoiceTimer(), 250);
        this.updateVoiceTimer();

        if (indicator) {
            indicator.style.display = 'flex';
        }
        if (timer) {
            timer.textContent = '00:00';
        }
        if (recordBtn) {
            recordBtn.disabled = false;
            recordBtn.classList.add('recording');
            // 使用 innerHTML 保持SVG图标
            recordBtn.innerHTML = `
                <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M6,6H18V18H6V6Z"/>
                </svg>
                停止
            `;
        }

        recorder.start();
    } catch (error) {
        console.error('startVoiceRecording failed:', error);
        this.showNotification('语音录制失败: ' + (error && error.message ? error.message : String(error)), 'error');
        this.cleanupVoiceStream();
        this.resetVoiceUI();
    }
};

SecureTransferApp.prototype.stopVoiceRecording = function(send = true) {
    this.voiceSendOnStop = !!send;

    const elements = this.voiceElements || {};
    const recordBtn = elements.recordBtn || null;
    if (recordBtn) {
        recordBtn.disabled = true;
        // 使用 innerHTML 保持SVG图标
        recordBtn.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z"/>
            </svg>
            处理中...
        `;
    }

    if (this.voiceRecorder && this.voiceRecorder.state === 'recording') {
        try {
            this.voiceRecorder.stop();
        } catch (error) {
            console.error('stopVoiceRecording failed:', error);
            this.voiceSendOnStop = false;
            this.cleanupVoiceStream();
            this.resetVoiceUI();
        }
    } else {
        this.handleVoiceRecorderStop().catch((err) => {
            console.error('handleVoiceRecorderStop failed:', err);
        });
    }
};

SecureTransferApp.prototype.cancelVoiceRecording = function() {
    this.voiceSendOnStop = false;

    if (this.voiceRecorder && this.voiceRecorder.state === 'recording') {
        try {
            this.voiceRecorder.stop();
        } catch (error) {
            console.error('cancelVoiceRecording failed:', error);
        }
    } else {
        this.voiceChunks = [];
        this.cleanupVoiceStream();
        this.resetVoiceUI();
    }

    this.showNotification('已取消语音录制', 'info');
};

SecureTransferApp.prototype.handleVoiceRecorderStop = async function() {
    if (this.voiceRecordingTimer) {
        clearInterval(this.voiceRecordingTimer);
        this.voiceRecordingTimer = null;
    }

    const elements = this.voiceElements || {};
    const indicator = elements.indicator || null;
    const timer = elements.timer || null;
    const recordBtn = elements.recordBtn || null;

    const durationMs = this.voiceRecordingStart ? Date.now() - this.voiceRecordingStart : 0;
    const durationSeconds = Math.max(0, Math.round(durationMs / 1000));
    this.voiceRecordingStart = null;

    if (indicator) {
        indicator.style.display = 'none';
    }
    if (timer) {
        timer.textContent = this.formatVoiceDuration(durationSeconds);
    }

    const chunks = this.voiceChunks.slice();
    this.voiceChunks = [];
    const sendVoice = this.voiceSendOnStop === true;
    this.voiceSendOnStop = false;
    const recorder = this.voiceRecorder || null;
    this.voiceRecorder = null;

    if (!sendVoice) {
        if (recordBtn) {
            recordBtn.disabled = false;
        }
        this.resetVoiceUI();
        this.cleanupVoiceStream();
        return;
    }

    if (durationSeconds < 1 || chunks.length === 0) {
        this.showNotification('录音时间太短', 'warning');
        if (recordBtn) {
            recordBtn.disabled = false;
        }
        this.resetVoiceUI();
        this.cleanupVoiceStream();
        return;
    }

    if (recordBtn) {
        recordBtn.disabled = true;
        // 使用 innerHTML 保持SVG图标
        recordBtn.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
            </svg>
            上传中...
        `;
    }

    try {
        let mimeType = 'audio/webm';
        if (recorder && recorder.mimeType) {
            mimeType = recorder.mimeType;
        } else if (chunks[0] && chunks[0].type) {
            mimeType = chunks[0].type;
        }

        const blob = new Blob(chunks, { type: mimeType });

        // 根据MIME类型确定文件扩展名
        let extension = 'webm';
        if (mimeType.includes('ogg')) {
            extension = 'ogg';
        } else if (mimeType.includes('mp4')) {
            extension = 'mp4';
        } else if (mimeType.includes('mpeg')) {
            extension = 'mp3';
        } else if (mimeType.includes('wav')) {
            extension = 'wav';
        }

        const fileName = `voice-${Date.now()}.${extension}`;

        // 确保blob有内容
        if (!blob || blob.size === 0) {
            throw new Error('录音数据为空');
        }

        console.log('Creating voice file:', {
            fileName: fileName,
            blobSize: blob.size,
            blobType: blob.type,
            mimeType: mimeType
        });

        let voiceFile;
        try {
            // 尝试创建File对象
            voiceFile = new File([blob], fileName, {
                type: blob.type || mimeType,
                lastModified: Date.now()
            });
            console.log('File object created successfully:', voiceFile.name, voiceFile.size);
        } catch (fileError) {
            console.warn('Failed to create File object, using Blob fallback:', fileError);
            // 如果File构造函数不支持，使用Blob作为备用
            voiceFile = new Blob([blob], { type: blob.type || mimeType });

            // 手动添加文件属性
            try {
                Object.defineProperty(voiceFile, 'name', {
                    value: fileName,
                    writable: false,
                    enumerable: true
                });
                Object.defineProperty(voiceFile, 'lastModified', {
                    value: Date.now(),
                    writable: false,
                    enumerable: true
                });
            } catch (defineErr) {
                console.warn('Failed to define file properties:', defineErr);
                // 最后的备用方案
                voiceFile.name = fileName;
                voiceFile.lastModified = Date.now();
            }
        }

        // 检查房间ID
        if (!this.currentRoom) {
            throw new Error('请先加入房间');
        }

        console.log('Uploading voice file:', {
            fileName: voiceFile.name,
            fileSize: voiceFile.size,
            fileType: voiceFile.type,
            duration: durationSeconds,
            room: this.currentRoom
        });

        const uploadResult = await this.uploadFile(voiceFile, {
            isVoice: true,
            duration: durationSeconds,
            mime: blob.type || mimeType
        });

        // 额外确保语音消息ID被记录
        if (uploadResult && uploadResult.data && uploadResult.data.id) {
            if (!this._ownMessageIds) {
                this._ownMessageIds = new Set();
            }
            this._ownMessageIds.add(uploadResult.data.id);
            console.log('Voice message ID recorded:', uploadResult.data.id);
        }
    } catch (error) {
        console.error('Failed to send voice message:', error);
        this.showNotification('语音发送失败: ' + (error && error.message ? error.message : String(error)), 'error');
    } finally {
        if (recordBtn) {
            recordBtn.disabled = false;
        }
        this.resetVoiceUI();
        this.cleanupVoiceStream();
    }
};

SecureTransferApp.prototype.resetVoiceUI = function() {
    const elements = this.voiceElements || {};
    const indicator = elements.indicator || null;
    const timer = elements.timer || null;
    const recordBtn = elements.recordBtn || null;
    const initialLabel = elements.initialLabel && elements.initialLabel.length > 0 ? elements.initialLabel : '语音';

    if (indicator) {
        indicator.style.display = 'none';
    }

    if (timer) {
        timer.textContent = '00:00';
    }

    if (recordBtn) {
        recordBtn.disabled = false;
        recordBtn.classList.remove('recording');
        recordBtn.title = '';

        // 使用 innerHTML 而不是 textContent 来保持SVG图标
        recordBtn.innerHTML = `
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 8a1 1 0 0 0-1 1v1a7 7 0 0 0 6 6.92V22h2v-2.08A7 7 0 0 0 20 13v-1a1 1 0 0 0-1-1h-1v2a6 6 0 1 1-12 0v-2Z"/>
            </svg>
            ${initialLabel}
        `;
    }
};

SecureTransferApp.prototype.updateVoiceTimer = function() {
    if (!this.voiceRecordingStart) {
        return;
    }

    const elements = this.voiceElements || {};
    const timer = elements.timer || null;
    if (!timer) {
        return;
    }

    const elapsed = Math.max(0, Math.round((Date.now() - this.voiceRecordingStart) / 1000));
    timer.textContent = this.formatVoiceDuration(elapsed);
};

SecureTransferApp.prototype.cleanupVoiceStream = function() {
    if (this.voiceStream) {
        try {
            this.voiceStream.getTracks().forEach((track) => track.stop());
        } catch (error) {
            console.warn('Failed to stop voice stream tracks:', error);
        }
    }
    this.voiceStream = null;
};

SecureTransferApp.prototype.formatVoiceDuration = function(seconds) {
    // 增强的容错处理
    let total = 0;

    if (seconds !== undefined && seconds !== null) {
        const parsed = Number(seconds);
        if (!isNaN(parsed) && parsed >= 0) {
            total = Math.floor(parsed);
        }
    }

    // 处理超长时长（超过99分钟显示小时）
    if (total >= 3600) {
        const hours = Math.floor(total / 3600);
        const mins = Math.floor((total % 3600) / 60);
        const secs = total % 60;
        return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }

    const mins = Math.floor(total / 60);
    const secs = total % 60;
    const paddedMins = mins.toString().padStart(2, '0');
    const paddedSecs = secs.toString().padStart(2, '0');
    return paddedMins + ':' + paddedSecs;
};

// 新增：将语音消息泡泡转换为音频播控组件
SecureTransferApp.prototype.transformToAudioPlayer = function(messageBubble, audioEl, fileInfo, cleanupCallback) {
    try {
        if (!messageBubble || !audioEl) {
            console.warn('transformToAudioPlayer: missing required parameters');
            return;
        }

        const bubbleContent = messageBubble.querySelector('.file-bubble-content');
        const bubbleActions = messageBubble.querySelector('.bubble-actions');

        if (!bubbleContent || !bubbleActions) {
            console.warn('transformToAudioPlayer: missing bubble elements');
            return;
        }

        console.log('Transforming voice bubble to audio player...');

        // 检查音频是否正在播放
        const playIconMarkup = `
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8,5.14V19.14L19,12.14L8,5.14Z"/>
            </svg>
        `;
        const pauseIconMarkup = `
            <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                <path d="M14,19H18V5H14M6,19H10V5H6V19Z"/>
            </svg>
        `;

        const duration = audioEl.duration || 0;
        const durationText = this.formatDuration(duration);
        const isPlaying = !(audioEl.paused || audioEl.ended);
        const statusText = audioEl.ended
            ? '播放结束'
            : (isPlaying ? '正在播放' : (audioEl.currentTime > 0 ? '已暂停' : '准备播放'));
        const controlIconMarkup = isPlaying ? pauseIconMarkup : playIconMarkup;

        bubbleActions.style.display = 'none';

        const existingPlayer = bubbleContent.querySelector('.audio-player-container');
        if (existingPlayer) {
            const statusEl = existingPlayer.querySelector('.audio-player-status');
            const totalTimeEl = existingPlayer.querySelector('.audio-total-time');
            const pauseBtn = existingPlayer.querySelector('.pause-btn');
            if (statusEl) statusEl.textContent = statusText;
            if (totalTimeEl) totalTimeEl.textContent = durationText;
            if (pauseBtn) pauseBtn.innerHTML = controlIconMarkup;
            return;
        }

        // 创建完整的音频播控界面
        const playerHTML = `
            <div class="audio-player-container">
                <div class="audio-player-header">
                    <div class="audio-player-info">
                        <svg class="audio-player-icon" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 8a1 1 0 0 0-1 1v1a7 7 0 0 0 6 6.92V22h2v-2.08A7 7 0 0 0 20 13v-1a1 1 0 0 0-1-1h-1v2a6 6 0 1 1-12 0v-2Z"/>
                        </svg>
                        <div class="audio-player-details">
                            <div class="audio-player-title">语音消息</div>
                            <div class="audio-player-status">${statusText}</div>
                        </div>
                    </div>
                    <button type="button" class="audio-close-btn" title="关闭播放">
                        <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z"/>
                        </svg>
                    </button>
                </div>
                <div class="audio-progress-section">
                    <div class="audio-progress-bar">
                        <div class="audio-progress-fill"></div>
                        <div class="audio-progress-handle"></div>
                    </div>
                    <div class="audio-time-display">
                        <span class="audio-current-time">00:00</span>
                        <span class="audio-total-time">${durationText}</span>
                    </div>
                </div>
                <div class="audio-controls">
                    <button type="button" class="audio-control-btn pause-btn">
                        ${controlIconMarkup}
                    </button>
                </div>
            </div>
        `;

        // 替换整个泡泡内容
        bubbleContent.innerHTML = playerHTML;
        bubbleActions.style.display = 'none'; // 隐藏原始操作区域

        // 获取控制元素
        const progressBar = bubbleContent.querySelector('.audio-progress-bar');
        const progressFill = bubbleContent.querySelector('.audio-progress-fill');
        const progressHandle = bubbleContent.querySelector('.audio-progress-handle');
        const currentTimeEl = bubbleContent.querySelector('.audio-current-time');
        const pauseBtn = bubbleContent.querySelector('.pause-btn');
        const closeBtn = bubbleContent.querySelector('.audio-close-btn');

        // 绑定暂停/播放按钮
        if (pauseBtn) {
            pauseBtn.addEventListener('click', () => {
                if (audioEl.paused) {
                    if (audioEl.ended) {
                        audioEl.currentTime = 0;
                    }
                    // 恢复播放
                    const playPromise = audioEl.play();
                    if (playPromise !== undefined) {
                        playPromise.then(() => {
                            audioEl.dataset.state = 'playing';
                            pauseBtn.innerHTML = pauseIconMarkup;
                            const statusEl = bubbleContent.querySelector('.audio-player-status');
                            if (statusEl) statusEl.textContent = '正在播放';
                        }).catch(error => {
                            console.error('Resume play failed:', error);
                            // 播放失败时退出播放界面
                            cleanupCallback();
                        });
                    } else {
                        // 旧版浏览器
                        audioEl.dataset.state = 'playing';
                        pauseBtn.innerHTML = pauseIconMarkup;
                        const statusEl = bubbleContent.querySelector('.audio-player-status');
                        if (statusEl) statusEl.textContent = '正在播放';
                    }
                } else {
                    // 暂停播放（不退出播放界面）
                    audioEl.pause();
                    audioEl.dataset.state = 'paused';
                    pauseBtn.innerHTML = playIconMarkup;
                    const statusEl = bubbleContent.querySelector('.audio-player-status');
                    if (statusEl) statusEl.textContent = '已暂停';
                }
            });
        }

        // 绑定关闭按钮
        if (closeBtn && typeof cleanupCallback === 'function') {
            closeBtn.addEventListener('click', () => {
                console.log('Close button clicked');
                cleanupCallback();
            });
        }

        // 绑定进度条点击
        if (progressBar) {
            progressBar.addEventListener('click', (e) => {
                const rect = progressBar.getBoundingClientRect();
                const clickX = e.clientX - rect.left;
                const percentage = Math.max(0, Math.min(1, clickX / rect.width));
                const newTime = percentage * audioEl.duration;
                audioEl.currentTime = newTime;
            });
        }

        // 更新进度条函数
        const updateProgress = () => {
            if (audioEl.duration && progressFill && progressHandle && currentTimeEl) {
                const percentage = (audioEl.currentTime / audioEl.duration) * 100;
                progressFill.style.width = percentage + '%';
                progressHandle.style.left = percentage + '%';
                currentTimeEl.textContent = this.formatDuration(audioEl.currentTime);
            }
        };

        // 绑定时间更新事件
        audioEl.ontimeupdate = updateProgress;

        // 初始更新
        updateProgress();

        console.log('Audio player transformation completed successfully');

    } catch (error) {
        console.error('Error in transformToAudioPlayer:', error);
    }
};

// 新增：获取语音消息的友好显示名称
SecureTransferApp.prototype.getVoiceDisplayName = function(fileInfo) {
    // 始终返回友好的显示名称，不显示技术格式
    if (!fileInfo) {
        return '语音消息';
    }

    // 检查是否有自定义名称（但排除技术格式名称）
    const name = fileInfo.name || '';
    const filename = fileInfo.filename || '';

    // 技术格式名称列表
    const technicalFormats = [
        'webm', 'ogg', 'mp3', 'wav', 'mp4', 'm4a', 'aac',
        'voice.webm', 'voice.ogg', 'voice.mp3', 'voice.wav',
        'audio.webm', 'audio.ogg', 'audio.mp3', 'audio.wav'
    ];

    // 检查名称是否为技术格式
    const isNameTechnical = technicalFormats.some(format =>
        name.toLowerCase() === format ||
        name.toLowerCase().endsWith('.' + format) ||
        name.toLowerCase().startsWith('voice-') ||
        name.toLowerCase().startsWith('audio-')
    );

    const isFilenameTechnical = technicalFormats.some(format =>
        filename.toLowerCase().includes(format)
    );

    // 如果名称不是技术格式且有意义，使用它
    if (name && !isNameTechnical && name.length > 0 && name !== filename) {
        return name;
    }

    // 否则返回默认的友好名称
    return '语音消息';
};

// 新增：格式化音频时长
SecureTransferApp.prototype.formatDuration = function(seconds) {
    if (!seconds || isNaN(seconds) || !isFinite(seconds)) {
        return '00:00';
    }

    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

SecureTransferApp.prototype.getAudioErrorMessage = function(errorCode) {
    const errorMessages = {
        1: 'MEDIA_ERR_ABORTED - 播放被中止',
        2: 'MEDIA_ERR_NETWORK - 网络错误',
        3: 'MEDIA_ERR_DECODE - 解码错误',
        4: 'MEDIA_ERR_SRC_NOT_SUPPORTED - 不支持的音频格式'
    };
    return errorMessages[errorCode] || '未知播放错误';
};

// 新增：检测浏览器音频支持情况
SecureTransferApp.prototype.detectAudioSupport = function() {
    if (this._audioSupportCache) {
        return this._audioSupportCache;
    }

    const testAudio = document.createElement('audio');
    const formats = [
        'audio/webm',
        'audio/webm;codecs=opus',
        'audio/ogg',
        'audio/ogg;codecs=opus',
        'audio/mp4',
        'audio/mpeg',
        'audio/wav'
    ];

    const support = {};
    formats.forEach(format => {
        const canPlay = testAudio.canPlayType(format);
        support[format] = canPlay;
        console.log(`Audio support - ${format}: ${canPlay}`);
    });

    this._audioSupportCache = support;
    return support;
};

// 新增：获取最佳支持的音频格式
SecureTransferApp.prototype.getBestAudioFormat = function(originalMime) {
    const support = this.detectAudioSupport();

    // 如果原始格式有很好的支持，优先使用
    if (originalMime && support[originalMime] === 'probably') {
        console.log(`Using original format (probably supported): ${originalMime}`);
        return originalMime;
    }

    // 按兼容性和质量排序的优先级列表
    const priorities = [
        { format: 'audio/wav', score: 10 },           // 最广泛支持，无损
        { format: 'audio/mpeg', score: 9 },           // MP3，广泛支持，有损但兼容性好
        { format: 'audio/mp4', score: 8 },            // MP4音频，现代浏览器支持好
        { format: originalMime, score: 7 },           // 原始格式
        { format: 'audio/ogg', score: 6 },            // OGG，开源格式
        { format: 'audio/webm', score: 5 },           // WebM，现代格式但兼容性一般
        { format: 'audio/webm;codecs=opus', score: 4 },
        { format: 'audio/ogg;codecs=opus', score: 3 }
    ];

    // 过滤掉重复的格式并按支持度排序
    const uniqueFormats = [];
    const seen = new Set();

    for (const item of priorities) {
        if (item.format && !seen.has(item.format)) {
            seen.add(item.format);
            const supportLevel = support[item.format] || '';
            uniqueFormats.push({
                format: item.format,
                score: item.score,
                support: supportLevel,
                priority: supportLevel === 'probably' ? 100 : (supportLevel === 'maybe' ? 50 : 0)
            });
        }
    }

    // 按优先级排序（支持度 + 格式质量分数）
    uniqueFormats.sort((a, b) => (b.priority + b.score) - (a.priority + a.score));

    console.log('Audio format candidates:', uniqueFormats);

    // 返回最佳格式
    const bestFormat = uniqueFormats[0];
    if (bestFormat && bestFormat.priority > 0) {
        console.log(`Best audio format: ${bestFormat.format} (support: ${bestFormat.support})`);
        return bestFormat.format;
    }

    // 如果都不支持，返回WAV作为最后备选
    console.log('No supported audio format found, using WAV as fallback');
    return 'audio/wav';
};

// 新增：验证音频数据完整性
SecureTransferApp.prototype.validateAudioData = function(blob, expectedMime) {
    if (!blob || blob.size === 0) {
        return { valid: false, error: '音频数据为空' };
    }

    // 检查最小文件大小（音频文件通常至少几KB）
    if (blob.size < 100) {
        return { valid: false, error: '音频文件太小，可能损坏' };
    }

    // 检查MIME类型
    const actualMime = blob.type;
    if (!actualMime && !expectedMime) {
        return { valid: false, error: '无法确定音频格式' };
    }

    // 检查是否为音频MIME类型
    const mimeToCheck = actualMime || expectedMime;
    if (mimeToCheck && !mimeToCheck.startsWith('audio/') && mimeToCheck !== 'application/octet-stream') {
        return { valid: false, error: `不是音频格式: ${mimeToCheck}` };
    }

    return { valid: true };
};

SecureTransferApp.prototype.playVoiceMessage = async function(button, audioEl, fileInfo) {
    const voiceRoom=this.currentRoom;
    if (!button || !audioEl || !fileInfo) {
        return;
    }

    const playLabel = button.dataset.playLabel || button.textContent.trim() || 'Play';
    const stopLabel = button.dataset.stopLabel || 'Stop';
    button.dataset.playLabel = playLabel;
    button.dataset.stopLabel = stopLabel;

    // 获取消息泡泡容器
    const messageBubble = button.closest('.message-bubble');
    const bubbleContent = messageBubble ? messageBubble.querySelector('.file-bubble-content') : null;
    const bubbleActions = messageBubble ? messageBubble.querySelector('.bubble-actions') : null;

    // 保存原始内容
    let originalBubbleContent = null;
    let originalBubbleActions = null;
    if (bubbleContent) {
        originalBubbleContent = bubbleContent.innerHTML;
    }
    if (bubbleActions) {
        originalBubbleActions = bubbleActions.innerHTML;
    }

    const cleanup = () => {
        audioEl.onended = null;
        audioEl.onpause = null;
        audioEl.onerror = null;
        audioEl.onloadstart = null;
        audioEl.oncanplay = null;
        audioEl.ontimeupdate = null;
        if (audioEl.dataset.objectUrl) {
            URL.revokeObjectURL(audioEl.dataset.objectUrl);
            audioEl.removeAttribute('data-object-url');
        }
        audioEl.dataset.state = 'stopped';
        if (!audioEl.paused) {
            try {
                audioEl.pause();
            } catch (_) {}
        }
        try {
            audioEl.currentTime = 0;
        } catch (_) {}
        audioEl.removeAttribute('src');
        audioEl.style.display = 'none';

        // 恢复原始泡泡内容
        if (bubbleContent && originalBubbleContent) {
            bubbleContent.innerHTML = originalBubbleContent;
        }
        if (bubbleActions && originalBubbleActions) {
            bubbleActions.innerHTML = originalBubbleActions;
            bubbleActions.style.display = ''; // 确保显示操作区域

            // 重新绑定播放按钮事件
            const newPlayBtn = bubbleActions.querySelector('.voice-play-btn');
            const newAudioEl = bubbleActions.querySelector('.voice-audio');
            if (newPlayBtn && newAudioEl) {
                newPlayBtn.addEventListener('click', () => this.playVoiceMessage(newPlayBtn, newAudioEl, fileInfo));
            }
        }

        // 标记为已播放过的泡泡
        if (messageBubble) {
            messageBubble.classList.add('voice-played');
        }
    };

    if (audioEl.dataset.state === 'playing') {
        audioEl.pause();
        audioEl.dataset.state = 'paused';
        if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
            this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
        }
        return;
    }

    button.disabled = true;
    button.textContent = 'Loading...';
    audioEl.dataset.state = 'loading';
    if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
        this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
    }

    try {
        let blob = this.voiceCache ? this.voiceCache.get(fileInfo.filename) : null;
        let responseContentType = null; // 在外部定义变量
        if(!blob && (this.roomMode==='e2ee-v1' || fileInfo.fileEnvelope)) {
            const output=await this.streamFile(fileInfo,voiceRoom,'voice');
            if(voiceRoom!==this.currentRoom || this._forgetting || !audioEl.isConnected){await this.releaseOutput(output);cleanup();return;}
            blob=output.blob;this.voiceCache?.set(fileInfo.filename,blob);
        }

        if (!blob) {
            const downloadUrl = this.downloadURL(this.currentRoom, fileInfo.filename);
            console.log('Downloading audio from:', downloadUrl);

            // 改进的fetch配置，处理CORS和缓存问题
            const response = await fetch(downloadUrl, {
                method: 'GET',
                mode: 'cors', // 明确设置CORS模式
                cache: 'no-cache',
                credentials: 'same-origin', // 包含同源凭据
                headers: {
                    'Accept': 'audio/*, application/octet-stream, */*',
                    'Cache-Control': 'no-cache'
                }
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => '');
                throw new Error(`Download failed: ${response.status} ${response.statusText}${errorText ? ' - ' + errorText : ''}`);
            }

            // 检查响应的Content-Type和其他重要头部
            responseContentType = response.headers.get('Content-Type');
            const contentLength = response.headers.get('Content-Length');
            const accessControlHeaders = {
                'Access-Control-Allow-Origin': response.headers.get('Access-Control-Allow-Origin'),
                'Access-Control-Allow-Methods': response.headers.get('Access-Control-Allow-Methods'),
                'Access-Control-Allow-Headers': response.headers.get('Access-Control-Allow-Headers')
            };

            console.log('Server response headers:', {
                'Content-Type': responseContentType,
                'Content-Length': contentLength,
                'CORS': accessControlHeaders
            });

            // 验证响应内容
            if (contentLength && parseInt(contentLength) === 0) {
                throw new Error('服务器返回空文件');
            }

            if (fileInfo.encrypted && window.encryption && window.encryption.isSupported && window.encryption.roomKey) {
                const buffer = await response.arrayBuffer();
                console.log('Downloaded encrypted buffer size:', buffer.byteLength);
                const encryptedBlob = new Blob([buffer], { type: 'application/octet-stream' });
                blob = await window.encryption.decryptFile(encryptedBlob, fileInfo.name || 'voice');
                console.log('Decrypted blob:', blob ? `${blob.size} bytes, type: ${blob.type}` : 'null');
            } else {
                blob = await response.blob();
                console.log('Downloaded blob:', blob ? `${blob.size} bytes, type: ${blob.type}` : 'null');
            }

            if (!blob) {
                throw new Error('Unable to decode voice message');
            }

            if (this.voiceCache) {
                this.voiceCache.set(fileInfo.filename, blob);
            }
        }

        // 如果blob没有正确的MIME类型，尝试从响应头或fileInfo中获取
        if (!blob.type || blob.type === 'application/octet-stream') {
            let correctMimeType = responseContentType;
            if (!correctMimeType || correctMimeType === 'application/octet-stream') {
                correctMimeType = fileInfo.mime || fileInfo.type || 'audio/webm';
            }
            console.log('Correcting blob MIME type to:', correctMimeType);
            blob = new Blob([blob], { type: correctMimeType });
        }

        // 智能音频格式处理
        let originalMimeType = blob.type;
        if (!originalMimeType || originalMimeType === 'application/octet-stream') {
            // 尝试从 fileInfo 获取 MIME 类型
            originalMimeType = fileInfo.mime || fileInfo.type || 'audio/webm';
        }

        console.log('=== 音频播放调试信息 ===');
        console.log('Original MIME type:', originalMimeType);
        console.log('Blob size:', blob.size);
        console.log('Response Content-Type:', responseContentType);

        // 使用智能格式检测获取最佳支持的格式
        const bestMimeType = this.getBestAudioFormat(originalMimeType);
        console.log('Selected best format:', bestMimeType);

        // 验证音频数据完整性
        const validation = this.validateAudioData(blob, originalMimeType);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        // 创建优化的blob，确保正确的MIME类型
        const finalBlob = new Blob([blob], { type: bestMimeType });

        // 再次验证最终的blob
        if (!finalBlob || finalBlob.size === 0) {
            throw new Error('音频数据处理后无效');
        }

        if(voiceRoom!==this.currentRoom || !audioEl.isConnected) {cleanup();return;}
        const objectUrl = URL.createObjectURL(finalBlob);
        audioEl.dataset.objectUrl = objectUrl;
        audioEl.dataset.state = 'loading';

        // 重置重试计数
        audioEl.dataset.retryCount = '0';

        // 配置音频元素以提高兼容性
        audioEl.crossOrigin = 'anonymous'; // 处理CORS问题
        audioEl.preload = 'metadata'; // 预加载元数据
        audioEl.controls = false; // 确保不显示默认控件

        // 添加音频格式支持检测
        console.log('Audio element canPlayType results:');
        console.log('- Original format:', audioEl.canPlayType(originalMimeType));
        console.log('- Best format:', audioEl.canPlayType(bestMimeType));
        console.log('- WAV:', audioEl.canPlayType('audio/wav'));
        console.log('- MP3:', audioEl.canPlayType('audio/mpeg'));

        // 设置错误处理，包含增强的重试机制
        audioEl.onerror = (e) => {
            console.error('Audio error:', e, audioEl.error);

            const retryCount = parseInt(audioEl.dataset.retryCount || '0');
            if (retryCount < 5) { // 增加重试次数
                audioEl.dataset.retryCount = String(retryCount + 1);
                console.log(`Retrying audio playback (attempt ${retryCount + 1})...`);

                // 更全面的格式降级策略
                const fallbackStrategies = [
                    { mime: 'audio/wav', desc: 'WAV format', crossOrigin: 'anonymous' },
                    { mime: 'audio/mpeg', desc: 'MP3 format', crossOrigin: 'anonymous' },
                    { mime: 'audio/mp4', desc: 'MP4 format', crossOrigin: 'anonymous' },
                    { mime: 'audio/ogg', desc: 'OGG format', crossOrigin: 'anonymous' },
                    { mime: 'audio/webm', desc: 'WebM format', crossOrigin: null },
                    { mime: '', desc: 'No MIME type', crossOrigin: null } // 最后尝试不设置MIME类型
                ];

                const strategy = fallbackStrategies[retryCount] || fallbackStrategies[fallbackStrategies.length - 1];
                console.log(`Trying fallback strategy ${retryCount + 1}: ${strategy.desc}`);

                // 创建新的blob，如果是最后一次尝试则不设置MIME类型
                const fallbackBlob = strategy.mime ?
                    new Blob([blob], { type: strategy.mime }) :
                    blob;

                // 配置CORS设置
                if (strategy.crossOrigin !== undefined) {
                    audioEl.crossOrigin = strategy.crossOrigin;
                }

                const newObjectUrl = URL.createObjectURL(fallbackBlob);

                // 清理旧的URL
                if (audioEl.dataset.objectUrl) {
                    URL.revokeObjectURL(audioEl.dataset.objectUrl);
                }

                audioEl.dataset.objectUrl = newObjectUrl;
                audioEl.src = newObjectUrl;

                // 重置音频元素状态
                audioEl.currentTime = 0;
                audioEl.load();
                return;
            }

            console.error('All audio format attempts failed');

            // 提供更详细的错误信息和建议
            let errorMsg = '音频播放失败';
            if (audioEl.error) {
                const errorCode = audioEl.error.code;
                const errorDetails = this.getAudioErrorMessage(errorCode);
                errorMsg = `播放错误 (${errorCode}): ${errorDetails}`;

                // 根据错误类型提供具体建议
                if (errorCode === 4) { // MEDIA_ERR_SRC_NOT_SUPPORTED
                    errorMsg += '\n建议：尝试使用不同的浏览器或更新浏览器版本';
                }
            } else {
                errorMsg = '音频格式不兼容，建议重新录制或使用其他浏览器';
            }

            this.showNotification(errorMsg, 'error');
            cleanup();
        };

        // 添加更多事件监听器用于调试
        audioEl.onloadstart = () => {
            console.log('Audio load started');
        };

        audioEl.onloadedmetadata = () => {
            console.log('Audio metadata loaded, duration:', audioEl.duration);
            if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
                this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
            }
        };

        audioEl.onloadeddata = () => {
            console.log('Audio data loaded');
        };

        // 设置加载完成处理
        audioEl.oncanplay = () => {
            console.log('Audio can play, duration:', audioEl.duration, 'readyState:', audioEl.readyState);
            if (audioEl.dataset.state === 'loading') {
                audioEl.dataset.state = 'playing';
                audioEl.style.display = 'block';
                button.textContent = stopLabel;

                audioEl.onended = () => {
                    console.log('Audio playback ended naturally');
                    audioEl.dataset.state = 'paused';
                    if (messageBubble) {
                        messageBubble.classList.add('voice-played');
                    }
                    if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
                        this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
                    }
                };
                // 移除自动cleanup的onpause事件，让用户手动控制暂停
                audioEl.onpause = null;

                // 添加播放前的额外检查
                const canPlayPromise = audioEl.play();
                if (canPlayPromise !== undefined) {
                    canPlayPromise.then(() => {
                        console.log('Audio playback started successfully');
                        // 播放成功后进行UI转换
                    try {
                                if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
                                    this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
                                }
                    } catch (transformError) {
                        console.warn('Failed to transform to audio player:', transformError);
                    }
                    }).catch(playError => {
                        console.error('Play promise rejected:', playError);

                        // 根据错误类型提供具体的解决建议
                        let errorMsg = '播放失败';
                        if (playError.name === 'NotAllowedError') {
                            errorMsg = '播放被阻止，请点击页面后重试';
                        } else if (playError.name === 'NotSupportedError') {
                            errorMsg = '音频格式不支持，尝试重新录制';
                        } else if (playError.name === 'AbortError') {
                            errorMsg = '播放被中断';
                        } else {
                            errorMsg = '播放失败: ' + (playError.message || '未知错误');
                        }

                        this.showNotification(errorMsg, 'error');
                        cleanup();
                    });
                } else {
                    // 旧版浏览器的兼容处理
                    console.log('Audio play() does not return a promise (legacy browser)');
                        try {
                            if (messageBubble && typeof this.transformToAudioPlayer === 'function') {
                                this.transformToAudioPlayer(messageBubble, audioEl, fileInfo, cleanup);
                            }
                        } catch (transformError) {
                            console.warn('Failed to transform to audio player:', transformError);
                        }
                }
            }
        };

        // 在设置源之前，检查浏览器兼容性并给出提示
        const audioSupport = this.detectAudioSupport();
        const hasAnySupport = Object.values(audioSupport).some(support => support === 'probably' || support === 'maybe');

        if (!hasAnySupport) {
            console.warn('Browser has limited audio support');
            this.showNotification('浏览器音频支持有限，可能无法播放语音消息', 'warning');
        }

        // 设置源并开始加载
        audioEl.src = objectUrl;
        audioEl.load(); // 强制重新加载
    } catch (error) {
        console.error('Failed to play voice message:', error);
        this.showNotification('播放失败: ' + (error && error.message ? error.message : String(error)), 'error');
        cleanup();
    } finally {
        button.disabled = false;
        if (audioEl.dataset.state !== 'playing' && audioEl.dataset.state !== 'loading') {
            cleanup();
        }
    }
};

let app;

document.addEventListener('DOMContentLoaded', () => {

    app = new SecureTransferApp();

});



SecureTransferApp.prototype.copyTextToClipboard = function(text) {

    return navigator.clipboard.writeText(text).then(() => {

        this.showNotification('房间链接已复制到剪贴板', 'success');

    }).catch(err => {

        console.error('复制失败:', err);

        this.fallbackCopyText(text);

    });

};

















// ---- Encryption controls & presence helpers ----

SecureTransferApp.prototype.updateRoomGuide = function(active, ready) {
    const guide = document.getElementById('emptyGuide');
    if (!guide) return;
    const encrypted = this.roomMode === 'e2ee-v1', compat = this.roomMode === 'compat-v1';
    const locked = encrypted && !ready;
    const state = !active ? 'inactive' : locked ? 'locked' : this.roomMode;
    if (guide.dataset.mode === state) return;
    guide.dataset.mode = state;
    document.getElementById('compatNotice').hidden = !active || !compat;
    document.getElementById('keyOptions').hidden = !active || !encrypted;
    document.getElementById('guideUnlock').hidden = !active || !locked;
    guide.querySelector('[data-add-files]').hidden = !active || locked;
    guide.querySelector('[data-copy-room]').hidden = !active || locked;
    guide.querySelector('.empty-footnote').hidden = !active || locked;
    const [status, title, hint] = !active ?
        ['尚未进入房间', '输入号码或邀请链接', '输入 3–12 位数字或字母，查看房间或创建新房间。'] : locked ?
        ['端到端加密 · 已锁定', '需要另一台设备确认', '输入房间号请求配对，或导入完整链接、口令邀请。'] : encrypted ?
        ['端到端加密', '先邀请，再发送。', '让对方在这里输入上方房间号。核对两端的配对码，确认加入后再发送。'] :
        [compat ? '兼容房 · 未加密' : '旧版房间', '先加入，再发送。', '让对方输入上方房间号。新设备只会收到加入后发送的内容。'];
    document.getElementById('guideStatus').textContent = status;
    document.getElementById('guideTitle').textContent = title;
    document.getElementById('guideText').textContent = hint;
};

SecureTransferApp.prototype.updateEncryptionStatus = function() {

    const encryptionBtn = document.getElementById('encryptionBtn');
    const encryptionIcon = document.getElementById('encryptionIcon');
    const encryptionText = document.getElementById('encryptionText');

    if (!encryptionBtn || !encryptionIcon || !encryptionText) {
        return;
    }

    const encryption = window.encryption;
    const encryptedRoom = this.roomMode === 'e2ee-v1', compat = this.roomMode === 'compat-v1';
    const ready = encryptedRoom && !this._checkingKey && this.hasBoundKey();
    const active = this.currentRoom && !this._forgetting && !this._bindingInvalid;
    const canSend = active && !this._clearSyncPending && (!encryptedRoom || ready);
    this.updateRoomGuide(active, ready);
    for (const button of document.querySelectorAll('#copyRoomBtn, [data-copy-room]')) {
        button.textContent = ready ? '复制含密钥链接' : '复制地址';
        button.disabled = !active;
    }
    for (const id of ['sendBtn', 'fileInput', 'uploadArea', 'voiceRecordBtn', 'clearRoomBtn']) {
        const node = document.getElementById(id);
        if (node) node.disabled = !canSend || id === 'voiceRecordBtn' && !this.voiceSupported;
    }
    const remember = document.getElementById('rememberKey');
    if (remember) { remember.disabled = !active || !ready; remember.checked = ready && !!encryption.remembered; }
    const unlock = document.getElementById('unlockRoomBtn');
    if (unlock) unlock.hidden = !active || !encryptedRoom || ready;
    encryptionBtn.classList.remove('enabled', 'disabled');
    encryptionIcon.style.display = !active || compat ? 'none' : '';
    if (!active) {
        encryptionText.textContent = this.currentRoom ? '已断开' : '未进入';
        encryptionBtn.disabled = true;
        this.setKeyState('locked', this.currentRoom ? '房间已变化，请重新进入' : '请选择或创建房间');
        return;
    }
    if (compat) {
        encryptionText.textContent = '兼容房';
        encryptionBtn.disabled = true;
        encryptionBtn.title = '兼容房未加密。需要端到端加密时，请新建加密房间';
        this.setKeyState('compat', '兼容房 · 未加密，服务器可读');
        return;
    }
    if (encryptedRoom) {
        encryptionText.textContent = ready ? '端到端加密' : '已锁定';
        encryptionBtn.disabled = false;
        encryptionBtn.title = ready ? '端到端加密不可关闭' : '导入完整链接或口令邀请';
        encryptionBtn.classList.add(ready ? 'enabled' : 'disabled');
        this.setKeyState(ready ? 'ready' : 'locked');
        return;
    }
    this.setKeyState('legacy', this.currentEncryption?.enabled ? undefined : '旧版 · 未加密');
    const lockedIconMarkup = '<path d="M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z"/>';
    const unlockedIconMarkup = '<path d="M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10A2,2 0 0,1 6,8H15V6A3,3 0 0,0 12,3A3,3 0 0,0 9,6H7A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,17A2,2 0 0,0 14,15A2,2 0 0,0 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17Z"/>';

    // 移除所有状态类
    encryptionBtn.classList.remove('enabled', 'disabled');

    if (!encryption || !encryption.isSupported) {
        encryptionIcon.innerHTML = unlockedIconMarkup;
        encryptionText.textContent = '不可用';
        encryptionBtn.classList.add('disabled');
        encryptionBtn.disabled = true;
        encryptionBtn.title = '当前环境不支持加密';
        return;
    }

    const enabled = !!(this.currentEncryption && this.currentEncryption.enabled && encryption.roomKey);
    if (enabled) {
        encryptionIcon.innerHTML = lockedIconMarkup;
        encryptionText.textContent = '已加密';
        encryptionBtn.classList.add('enabled');
        encryptionBtn.disabled = false;
        encryptionBtn.title = '房间加密已启用，点击切换';
    } else {
        encryptionIcon.innerHTML = unlockedIconMarkup;
        encryptionText.textContent = '未加密';
        encryptionBtn.classList.add('disabled');
        encryptionBtn.disabled = false;
        encryptionBtn.title = '未加密模式，点击启用加密';
    }

};



SecureTransferApp.prototype.ensureToggleE2EEButton = function() {
    // 不再需要动态创建按钮，因为我们现在使用固定的加密按钮
    return;
};



SecureTransferApp.prototype.clearLocalEncryption = function() {

    const encryption = window.encryption;

    if (encryption) {

        if (typeof encryption.clearKey === 'function') {

            encryption.clearKey();

        } else {

            encryption.roomKey = null;

            if (typeof encryption.keyBase64 !== 'undefined') {

                encryption.keyBase64 = null;

            }

        }

    }

    this.currentEncryption = { enabled: false, key: null };

    this.updateEncryptionStatus();

};



SecureTransferApp.prototype.syncEncryptionState = async function(serverState) {

    const encryption = window.encryption;

    const nextState = (serverState && typeof serverState === 'object') ? serverState : null;

    if (this.roomMode === 'compat-v1') {
        if (nextState?.enabled !== false) throw new Error('兼容房状态已变化，请重新进入');
        if (encryption.roomKey) encryption.clearKey();
        this.currentEncryption = {enabled: false, key: null};
        this.updateEncryptionStatus();
        return;
    }
    // E2EE public state intentionally contains no key. Only activateRoom may bind one.
    if (this.roomMode === 'e2ee-v1' || nextState?.mode === 'e2ee-v1') {
        this.roomMode = 'e2ee-v1';
        this.currentEncryption = {mode:'e2ee-v1',enabled:true,envelopeVersion:1};
        this.updateEncryptionStatus();
        return;
    }

    const shouldEnable = !!(nextState && nextState.enabled && nextState.key);

    const incomingKey = shouldEnable ? String(nextState.key) : null;



    if (!encryption || !encryption.isSupported) {

        this.currentEncryption = { enabled: false, key: null };

        this.updateEncryptionStatus();

        return;

    }



    try {

        if (shouldEnable) {

            if (encryption.keyBase64 !== incomingKey) {

                await encryption.importRoomKey(incomingKey, { roomId: this.currentRoom });

            }

            this.currentEncryption = { enabled: true, key: incomingKey };

        } else {

            if (typeof encryption.clearKey === 'function') {

                encryption.clearKey();

            } else {

                encryption.roomKey = null;

                if (typeof encryption.keyBase64 !== 'undefined') {

                    encryption.keyBase64 = null;

                }

            }

            this.currentEncryption = { enabled: false, key: null };

        }

    } catch (error) {

        console.error('同步加密状态失败:', error);

        this.showNotification('操作失败: ' + (error && error.message ? error.message : String(error)), 'error');

    }



    this.updateEncryptionStatus();

};



SecureTransferApp.prototype.clientStorageKey = function(room, mode, instance) {
    return 'clientId-' + room + (mode === 'compat-v1' ? '-' + instance : '');
};

SecureTransferApp.prototype.getOrCreateClientId = function(room = this.currentRoom, mode = this.roomMode, instance = this.roomInstance) {

    try {

        const key = this.clientStorageKey(room, mode, instance);

        let id = localStorage.getItem(key);

        if (!id) {

            id = Array.from(window.crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');

            localStorage.setItem(key, id);

        }

        return id;

    } catch (_) {

        return Math.random().toString(16).slice(2, 18);

    }

};



SecureTransferApp.prototype.getClientBaselineStorageKey = function(clientId) {

    const room = this.currentRoom || '';

    const id = clientId || this.clientId || '';

    return `clientBaseline-${room}-${id}`;

};



SecureTransferApp.prototype.getStoredClientBaseline = function(clientId) {

    try {

        const key = this.getClientBaselineStorageKey(clientId);

        const raw = localStorage.getItem(key);

        if (raw === null || raw === '') {

            return null;

        }

        const value = Number(raw);

        if (Number.isNaN(value) || value < 0) {

            return null;

        }

        return value;

    } catch (_) {

        return null;

    }

};



SecureTransferApp.prototype.persistClientBaseline = function(baseline, clientId) {

    const value = Number(baseline);

    if (Number.isNaN(value) || value < 0) {

        return;

    }

    try {

        const key = this.getClientBaselineStorageKey(clientId);

        localStorage.setItem(key, String(value));

    } catch (_) {}

};



SecureTransferApp.prototype.clearStoredClientBaseline = function(clientId) {

    try {

        const key = this.getClientBaselineStorageKey(clientId);

        localStorage.removeItem(key);

    } catch (_) {}

};



SecureTransferApp.prototype.updateClientBaseline = function(baseline, options = {}) {

    const value = Number(baseline);

    if (Number.isNaN(value) || value < 0) {

        return;

    }

    const current = typeof this.clientJoinBaseline === 'number' ? this.clientJoinBaseline : 0;

    if (current > value) {

        if (options.persist !== false) {

            this.persistClientBaseline(current, options.clientId);

        }

        return;

    }

    this.clientJoinBaseline = value;

    if (typeof this.lastMessageId !== 'number' || this.lastMessageId < value) {

        this.lastMessageId = value;

    }

    if (options.persist !== false) {

        this.persistClientBaseline(value, options.clientId);

    }

};



SecureTransferApp.prototype.initializeClientSession = async function(options = {}) {

    if (!this.currentRoom) {

        return null;

    }

    this.clientId = this.getOrCreateClientId();

    const storedBaseline = this.getStoredClientBaseline(this.clientId);

    // Baselines belong to this room/client session, not the previous room.
    // Prefer a successful presence response; local storage is an offline fallback.
    this.clientJoinBaseline = 0;

    const data = await this.registerClientPresence({

        includeClients: options.includeClients !== false,

        persistBaseline: options.persistBaseline !== false

    });

    if (!data && storedBaseline !== null) {

        this.updateClientBaseline(storedBaseline, { persist: false, clientId: this.clientId });

    }

    await this.restorePendingMessage();
    return data;

};



SecureTransferApp.prototype.registerClientPresence = async function(options = {}) {

    if (this._forgetting || !this.currentRoom || !this.clientId) {

        return null;

    }

    const includeClients = options.includeClients !== false;

    const persistBaseline = options.persistBaseline !== false;
    const presenceRoom=this.currentRoom,presenceInstance=this.roomInstance;

    try {

        const res = await fetch(this.getApiUrl('client-ping.php'), {

            method: 'POST',

            headers: { 'Content-Type': 'application/json' },

            body: JSON.stringify({

                room: this.currentRoom,

                client_id: this.clientId,

                ua: navigator.userAgent || '',
                mode: this.roomMode,
                room_instance: presenceInstance || undefined,
                envelopeVersion: this.roomMode === 'e2ee-v1' ? 1 : undefined

            })

        });

        const payload = await res.json().catch(() => null);

        if (!payload || this._forgetting || presenceRoom!==this.currentRoom || presenceInstance!==this.roomInstance) {

            return null;

        }

        if (!payload.success) {
            this.bindingError(payload.error);

            if (payload.error === 'FORCE_DISCONNECT') {

                this.handleForcedDisconnect();

            }

            return null;

        }

        const data = payload.data || {};
        if(!this.checkRoomBinding(data))return null;

        if (data.encryption) {

            await this.syncEncryptionState(data.encryption);

        }

        if (data.client && typeof data.client.baseline_id === 'number') {

            this.updateClientBaseline(data.client.baseline_id, {

                persist: persistBaseline,

                clientId: this.clientId

            });

        }

        if (includeClients && Array.isArray(data.clients)) {

            this.renderClients(data.clients);

        }

        return data;

    } catch (error) {

        console.warn('client ping failed:', error);

        return null;

    }

};



SecureTransferApp.prototype.clientPing = async function() {

    if (!this.currentRoom || !this.clientId) return;

    await this.registerClientPresence();

};



SecureTransferApp.prototype.startClientHeartbeat = function() {

    if (this.clientHeartbeatTimer) {

        clearInterval(this.clientHeartbeatTimer);

    }

    this.clientPing();

    this.clientHeartbeatTimer = setInterval(() => this.clientPing(), 30000);

};



SecureTransferApp.prototype.refreshClientsPeriodically = function() {

    if (this.clientsRefreshTimer) {

        clearInterval(this.clientsRefreshTimer);

    }

    this.clientsRefreshTimer = setInterval(() => this.loadClients(), 30000);

};


// Optimize polling and heartbeats based on page visibility and network status
SecureTransferApp.prototype.setupLifecycleHandlers = function() {
    const stopTimers = () => {
        try { this.stopPolling(); } catch (_) {}
        if (this.clientHeartbeatTimer) {
            clearInterval(this.clientHeartbeatTimer);
            this.clientHeartbeatTimer = null;
        }
        if (this.clientsRefreshTimer) {
            clearInterval(this.clientsRefreshTimer);
            this.clientsRefreshTimer = null;
        }
        // 停止客户端时长更新定时器
        this.stopClientsTickerTimer();
    };

    const startTimers = () => {
        if (this._bindingInvalid || this._forgetting || !this.currentRoom || document.hidden || navigator.onLine===false) return;
        try { this.requestSync(); } catch (_) {}
        try { this.startClientHeartbeat(); } catch (_) {}
        try { this.refreshClientsPeriodically(); } catch (_) {}
    };

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopTimers();this.setSyncStatus('后台暂停同步');
        } else {
            if(navigator.onLine!==false)startTimers();
        }
    });

    window.addEventListener('offline', () => {
        stopTimers();
        this.setSyncStatus('离线，等待联网');
        try { this.showNotification('网络已断开', 'warning'); } catch (_) {}
    });

    window.addEventListener('online', () => {
        if(!document.hidden)startTimers();
        try { this.showNotification('网络已恢复', 'info'); } catch (_) {}
    });
};



SecureTransferApp.prototype.loadClients = async function() {
    const clientsRoom=this.currentRoom, clientsInstance=this.roomInstance;

    if (!this.currentRoom) return;

    try {

        const res = await fetch(this.getApiUrl('client-ping.php') + '?' + this.roomParams(), {cache: 'no-store'});

        const data = await res.json().catch(() => null);

        if (!data || this._forgetting || clientsRoom!==this.currentRoom || clientsInstance!==this.roomInstance) return;
        if (!data.success && this.bindingError(data.error)) return;
        if(data.success && !this.checkRoomBinding(data.data))return;



        if (data.success) {

            if (data.data && Object.prototype.hasOwnProperty.call(data.data, 'encryption')) {

                await this.syncEncryptionState(data.data.encryption);

            }

            if (data.data && Array.isArray(data.data.clients)) {

                this.renderClients(data.data.clients);

            } else {

                this.renderClients([]);

            }

        } else if (data.error === 'FORCE_DISCONNECT') {

            this.handleForcedDisconnect();

        }

    } catch (error) {

        console.warn('loadClients failed:', error);

    }

};





SecureTransferApp.prototype.toggleE2EE = async function() {
    if (this._roomEntryBusy || this._bindingInvalid || this.roomMode === 'compat-v1') return;
    if (this.roomMode === 'e2ee-v1') {
        this.showNotification(window.encryption.roomKey ? '端到端加密不能切换为明文；密钥仅在本机管理' : '房间已锁定，请导入完整链接或口令邀请', 'info');
        if (!window.encryption.roomKey) this.showUnlockDialog();
        return;
    }

    if (!this.currentRoom) {

        this.showNotification('请先加入房间', 'warning');

        return;

    }

    const enable = !(this.currentEncryption && this.currentEncryption.enabled);

    try {

        const res = await fetch(this.getApiUrl('set-encryption.php'), {

            method: 'POST',

            headers: { 'Content-Type': 'application/json' },

            body: JSON.stringify({

                room: this.currentRoom,

                action: enable ? 'enable' : 'disable',

                client_id: this.clientId || ''

            })

        });

        const result = await res.json();

        if (!res.ok || !result.success) {

            throw new Error(result.error || '服务器错误');

        }



        const state = result.data ? result.data.encryption : null;

        await this.syncEncryptionState(state);

        this.updateURL();

        const message = enable ? '已开启房间加密，房间内设备将同步使用新密钥' : '已切换为明文传输';

        this.showNotification(message, enable ? 'success' : 'info');

    } catch (error) {

        console.error('切换加密失败:', error);

        this.showNotification('切换加密失败: ' + (error && error.message ? error.message : String(error)), 'error');

        this.updateEncryptionStatus();

    }

};



SecureTransferApp.prototype.handleForcedDisconnect = function() {

    try {

        this.showNotification('当前设备已被断开连接', 'warning');

    } catch (_) {}



    this._bindingInvalid = true;
    this.clearLocalEncryption();

    this.stopRoomActivity();

    if (this.clientHeartbeatTimer) {

        clearInterval(this.clientHeartbeatTimer);

        this.clientHeartbeatTimer = null;

    }

    if (this.clientsRefreshTimer) {

        clearInterval(this.clientsRefreshTimer);

        this.clientsRefreshTimer = null;

    }



    try {

        if (this.currentRoom) {

            this.clearStoredClientBaseline(this.clientId);

            localStorage.removeItem(this.clientStorageKey(this.currentRoom, this.roomMode, this.roomInstance));

        }

    } catch (_) {}



    setTimeout(() => {

        window.location.href = window.location.pathname;

    }, 1200);

};



SecureTransferApp.prototype.renderClients = function(clients) {

    const box = document.getElementById('clientsList');

    if (!box) return;



    if (!Array.isArray(clients) || clients.length === 0) {

        box.innerHTML = '<div class="empty-state">暂无设备</div>';

        return;

    }



    // Use calibrated 'now' to avoid server/client clock skew
    const now = Math.floor(Date.now() / 1000) + (this.serverTimeDeltaSec || 0);

    const html = clients

        .sort((a, b) => (b.last_seen || 0) - (a.last_seen || 0))

        .map(client => {

            const idFull = String(client.id || '');
            // Text escaping alone does not protect quoted data attributes.
            const idAttr = this.escapeHtml(idFull).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

            const isMe = idFull === this.clientId;

            const lastSeenTs = Number(client.last_seen || now);
            const joinedTs = Number(client.joined_at || lastSeenTs);

            // 确保时间计算的稳定性
            let seconds = Math.max(0, now - joinedTs);

            // 防止时间跳跃导致的异常值
            if (seconds > 86400) { // 超过24小时，可能是时间同步问题
                seconds = Math.max(0, lastSeenTs - joinedTs);
            }

            const rel = seconds < 60 ? `${seconds}s` :
                       seconds < 3600 ? `${Math.floor(seconds / 60)}m` :
                       `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`;

            const rawUa = String(client.ua || '');
            // Prefer specific browser tokens over the compatibility tokens in most UAs.
            const browser = /Edg(?:e|A|iOS)?\//i.test(rawUa) ? 'Edge' :
                /OPR\/|Opera\//i.test(rawUa) ? 'Opera' :
                /SamsungBrowser\//i.test(rawUa) ? 'Samsung Internet' :
                /Firefox\/|FxiOS\//i.test(rawUa) ? 'Firefox' :
                /Chrome\/|CriOS\//i.test(rawUa) ? 'Chrome' :
                /Safari\//i.test(rawUa) ? 'Safari' : '';
            const os = /iPhone|iPad|iPod/i.test(rawUa) ? 'iOS' :
                /Android/i.test(rawUa) ? 'Android' :
                /Windows/i.test(rawUa) ? 'Windows' :
                /CrOS/i.test(rawUa) ? 'ChromeOS' :
                /Macintosh|Mac OS X/i.test(rawUa) ? 'macOS' :
                /Linux/i.test(rawUa) ? 'Linux' : '';
            const name = isMe ? '这台设备' : ([browser, os].filter(Boolean).join(' · ') || '其他设备');
            const ua = this.escapeHtml(rawUa || '未提供');
            const ip = this.escapeHtml(String(client.ip || '未提供'));
            const kickBtn = !isMe ? `<button type="button" class="btn-link kick-client" data-client="${idAttr}">断开</button>` : '';

            return `<div class="client-item" data-client="${idAttr}" data-joined="${joinedTs}"><div class="client-summary"><span class="client-name">${this.escapeHtml(name)}</span><span class="ago">已在线 ${rel}</span>${kickBtn}</div><div class="client-ip">IP 地址：<span class="ip">${ip}</span></div><details class="client-details"><summary>设备详情</summary><dl><dt>设备标识</dt><dd class="cid">${this.escapeHtml(idFull || '未提供')}</dd><dt>浏览器信息</dt><dd class="u">${ua}</dd></dl></details></div>`;

        })

        .join('');



    box.innerHTML = html;

    this.attachClientActions();

    // Start local ticker to update online durations without extra network calls
    this.startClientsTickerTimer();
};



SecureTransferApp.prototype.attachClientActions = function() {

    const buttons = document.querySelectorAll('.kick-client');

    buttons.forEach(btn => {

        btn.addEventListener('click', () => {

            const target = btn.getAttribute('data-client');

            if (!target) return;

            if (target === this.clientId) {

                this.showNotification('无法断开当前设备', 'info');

                return;

            }

            this.kickClient(target);

        });

    });

};



SecureTransferApp.prototype.kickClient = async function(targetId) {

    if (!this.currentRoom || !targetId) return;

    try {

        const res = await fetch(this.getApiUrl('client-manage.php'), {

            method: 'POST',

            headers: { 'Content-Type': 'application/json' },

            body: JSON.stringify({

                room: this.currentRoom,

                mode: this.roomMode,
                room_instance: this.roomInstance || undefined,
                action: 'kick',

                target_id: targetId,

                client_id: this.clientId || ''

            })

        });

        const result = await res.json();

        if (!res.ok || !result.success) {

            throw new Error(result.error || '操作失败');

        }



        if (result.data && Array.isArray(result.data.clients)) {

            this.renderClients(result.data.clients);

        } else {

            this.loadClients();

        }

        this.showNotification('已断开指定设备', 'success');

    } catch (error) {

        console.error('断开设备失败:', error);

        this.showNotification('操作失败: ' + (error && error.message ? error.message : String(error)), 'error');

    }

};



// v1.4 room admission. Crypto and transfer primitives stay in their dedicated helpers.
SecureTransferApp.prototype.hasBoundKey = function() {
    const key=window.encryption;
    return !this._bindingInvalid && !!key?.roomKey && key.mode==='e2ee-v1' && !!this.roomInstance &&
        key.roomInstance===this.roomInstance && key.activeRoomId===this.currentRoom;
};
SecureTransferApp.prototype.validRoomId = function(room) {
    return typeof room==='string' && /^(?:[a-zA-Z0-9]{3,12}|[a-zA-Z]+-[a-f0-9]{6}|[a-f0-9]{16})$/.test(room);
};
// An empty room has no verifier. With history, require an authenticated item
// before enabling writes. One corrupt row must not invalidate the whole room.
SecureTransferApp.prototype.verifyHistoryKey = async function(history) {
    if(!history.length)return true;
    for(const row of history) {
        if(this._forgetting || !this.hasBoundKey())return false;
        try {
            if(row.type==='message')await window.encryption.decryptMessage(row.content);
            else {
                const info=typeof row.content==='string'?JSON.parse(row.content):row.content;
                await window.CipheroomStream.openMetadata(info.fileEnvelope,window.encryption);
            }
            return true;
        } catch(_) { /* Try another existing item, never send a test message. */ }
    }
    return false;
};
SecureTransferApp.prototype.setKeyState = function(state, detail) {
    this.keyState = state;
    const labels = {legacy:'旧版 · 服务器持有密钥',ready:'端到端加密 · 已就绪',locked:'端到端加密 · 已锁定',preparing:'正在加密准备',uploading:'正在上传密文',decrypting:'正在解密',error:'操作失败'};
    const node = document.getElementById('keyState');
    if (node) {node.dataset.state=state;node.textContent=detail || labels[state] || state;}
};
// Temporary delivery is a separate operation, not another chat membership.
// It never runs the message queue, changes the active room or starts a poll.
SecureTransferApp.prototype.showDropDialog = function() {
    if (this._roomEntryBusy || this._forgetting) return;
    this.showModal('临时投递', `<div class="drop-form">
        <p>只投递一个文件。上传完成后即可关页，对方稍后在首页输入六位取件码下载。</p>
        <p class="drop-warning">服务器可读，知道号码的人均可取件。请勿上传敏感文件。</p>
        <label for="dropFile">选择文件（最多 500 MiB）</label>
        <input id="dropFile" name="file" type="file">
        <p id="dropStatus" role="status"></p>
        <button id="dropSubmit" type="button" class="btn btn-primary">上传并生成取件码</button>
    </div>`);
    const input = document.getElementById('dropFile');
    const submit = document.getElementById('dropSubmit');
    const status = document.getElementById('dropStatus');
    input.addEventListener('change', () => { status.textContent = input.files[0]?.name || ''; });
    submit.addEventListener('click', async () => {
        const file = input.files[0];
        if (!file || file.size > 524288000) {
            status.textContent = file ? '文件超过 500 MiB，请选择更小的文件。' : '请先选择一个文件。';
            input.focus();
            return;
        }
        const form = new FormData();
        form.append('file', file);
        const xhr = new XMLHttpRequest();
        this._dropUpload = xhr;
        input.disabled = submit.disabled = true;
        status.textContent = '上传中，关闭窗口会取消投递…';
        try {
            const data = await new Promise((resolve, reject) => {
                xhr.open('POST', this.getApiUrl('drop.php'));
                xhr.responseType = 'json';
                xhr.timeout = 600000;
                xhr.upload.onprogress = event => {
                    if (event.lengthComputable) status.textContent = `上传中 ${Math.floor(event.loaded / event.total * 100)}% · 请勿关闭窗口`;
                };
                xhr.onload = () => xhr.status >= 200 && xhr.status < 300 && xhr.response?.success
                    ? resolve(xhr.response.data) : reject(new Error(xhr.response?.error || '未能投递，请检查文件大小后重试。'));
                xhr.onerror = xhr.ontimeout = () => reject(new Error('没有收到投递结果，请检查网络后重试。'));
                xhr.onabort = () => reject(new Error('投递已取消。'));
                xhr.send(form);
            });
            if (submit.isConnected) this.showDropResult(data, true);
        } catch (error) {
            status.textContent = error.message;
            input.disabled = submit.disabled = false;
        } finally { if (this._dropUpload === xhr) this._dropUpload = null; }
    });
};

SecureTransferApp.prototype.showDropResult = function(data, created = false) {
    if (!data || !/^\d{6}$/.test(data.room) || !/^[a-f0-9]{32}$/.test(data.room_instance) ||
        !data.filename || !data.name || !Number.isFinite(data.size) || !Number.isFinite(data.expires_at)) {
        throw new Error('投递记录无效，请核对取件码');
    }
    const expires = new Date(data.expires_at * 1000).toLocaleString('zh-CN');
    this.showModal(created ? '投递完成' : '临时取件', `<div class="drop-form">
        <p>取件码</p><strong id="dropCode" translate="no" dir="ltr"></strong>
        <p>${created ? '把号码告诉对方即可关页。对方在首页输入号码，点“进入”取件。' : '本次投递只有下方这一个文件。'}</p>
        <p id="dropName" dir="auto"></p><p id="dropExpiry"></p>
        <a id="dropDownload" class="btn btn-primary">下载文件</a>
        <p class="drop-warning">服务器可读，请妥善保管取件码。</p>
    </div>`);
    document.getElementById('dropCode').textContent = this.displayCode(data.room);
    document.getElementById('dropName').textContent = data.name;
    document.getElementById('dropExpiry').textContent = `${this.formatFileSize(data.size)} · ${expires} 到期`;
    const link = document.getElementById('dropDownload');
    link.href = this.downloadURL(data.room, data.filename, data.room_instance, 'drop-v1');
    link.download = data.name;
    if (created) document.getElementById('modalClose').focus();
};

SecureTransferApp.prototype.bindKeyControls = function() {
    document.getElementById('dropBtn')?.addEventListener('click', () => this.showDropDialog());
    document.getElementById('unlockRoomBtn')?.addEventListener('click',()=>this.showUnlockDialog());
    document.getElementById('forgetRoomBtn')?.addEventListener('click',()=>this.forgetCurrentRoom().catch(error=>this.showNotification(error.message,'error')));
    document.getElementById('createRoomBtn')?.addEventListener('click',()=>this.createNewRoom());
    document.getElementById('newCompatBtn')?.addEventListener('click',()=>this.createNewRoom(null, 'compat-v1'));
    document.getElementById('guideUnlock')?.addEventListener('click',()=>this.showUnlockDialog());
    document.getElementById('rememberKey')?.addEventListener('change',async event=>{
        try {await window.encryption.rememberKey(event.target.checked);this.updateEncryptionStatus();}
        catch(error) {event.target.checked=!!window.encryption.remembered;this.showNotification(error.message,'error');}
    });
};
SecureTransferApp.prototype.stopRoomActivity = function() {
    window.CipherPair?.stop();
    this.stopPolling();
    for (const name of ['clientHeartbeatTimer','clientsRefreshTimer','clientsTickerTimer']) {if(this[name])clearInterval(this[name]);this[name]=null;}
};
SecureTransferApp.prototype.parseRoomInput = function(value) {
    const raw=String(value || '').trim();
    if (!raw) throw new Error('请输入房间号或完整邀请链接');
    let input=raw;
    if (this.validRoomId(raw)) {
        const url=new URL(window.location.href);url.search='';url.hash='';url.searchParams.set('room',raw);input=url.href;
    } else if(raw.startsWith('#key=') && this.currentRoom) {
        const url=new URL(window.location.href);url.search='';url.searchParams.set('room',this.currentRoom);url.hash=raw;input=url.href;
    }
    const invitation=window.encryption.readInvitation(input);
    if (!this.validRoomId(invitation.roomId))throw new Error('房间号格式无效');
    return invitation;
};
SecureTransferApp.prototype.probeRoom = async function(room) {
    const response=await fetch(this.getApiUrl('room-info.php')+'?room='+encodeURIComponent(room),{cache:'no-store'});
    const result=await response.json();
    if(!response.ok || !result.success)throw new Error(result.error || '无法查询房间');
    return result.data;
};
SecureTransferApp.prototype.checkRoomBinding = function(data) {
    if(this._bindingInvalid)return false;
    if(!this.roomMode)return true;
    const changed=data?.mode && data.mode!==this.roomMode ||
        this.roomMode==='compat-v1' && (data?.mode!=='compat-v1' || data.room_instance!==this.roomInstance || data.encryption?.enabled!==false) ||
        this.roomMode==='e2ee-v1' &&
        (data?.room_instance!==this.roomInstance || data.envelopeVersion!==1 || data.encryption?.mode!=='e2ee-v1');
    if(!changed)return true;
    this._bindingInvalid=true;this.stopRoomActivity();window.encryption.clearKey();
    this._historyGeneration=(this._historyGeneration||0)+1;
    for(const task of this.transfers || [])if(task.room===this.currentRoom && ['preparing','uploading','waiting'].includes(task.state)) {
        task.state='paused';task.controller?.abort();task.xhr?.abort();
    }
    for(const job of this._downloads || [])job.controller.abort();
    this.releaseMedia();this.clearHistoryDisplay();this.updateEncryptionStatus();
    this.setSyncStatus('房间已变化，请重新进入');return false;
};
SecureTransferApp.prototype.applyRoomData = async function(data) {
    if(data.room!==this.currentRoom || data.mode!==this.roomMode || (data.room_instance || null)!==this.roomInstance || this.roomMode==='e2ee-v1' && data.envelopeVersion!==1)throw new Error('房间实例已变化，请重新打开邀请');
    await this.syncEncryptionState(data.encryption);
    if(data.client && typeof data.client.baseline_id==='number')this.updateClientBaseline(data.client.baseline_id,{persist:true,clientId:this.clientId});
    if(Array.isArray(data.clients))this.renderClients(data.clients);
};
SecureTransferApp.prototype.finishRoomEntry = async function(data) {
    this._bindingInvalid=false;
    this._checkingKey=this.roomMode==='e2ee-v1' && this.hasBoundKey() && !!data.latest_message_id;
    this.clientJoinBaseline=0;
    await this.applyRoomData(data);
    this.lastMessageId=0;this.lastClearId=null;
    this._historyGeneration=(this._historyGeneration||0)+1;
    this._ownMessageIds=new Set();this._pendingStorageBlocked=false;this.messageUncertain=null;
    this.clearHistoryDisplay();this.updateRoomInfo();this.updateEncryptionStatus();
    this.updateURL();
    // Locked peers may read public presence and opaque history, but not pending plaintext.
    if(!this._checkingKey && (this.roomMode!=='e2ee-v1' || this.hasBoundKey()))await this.restorePendingMessage();
    await this.loadHistory(true);
    if(this._bindingInvalid)return;
    this.startPolling();this.startClientHeartbeat();this.refreshClientsPeriodically();this.loadClients();
    window.CipherPair?.sync(this);
};
SecureTransferApp.prototype.enterInvitation = async function(value, typed = false) {
    if(this._roomEntryBusy || this._forgetting)return;
    this._roomEntryBusy=true;
    let switching=false, requestPair=false;
    try {
        const invitation=this.parseRoomInput(value);
        const info=await this.probeRoom(invitation.roomId);
        if (!info.exists) {
            if (invitation.kind !== 'address') throw new Error('邀请已失效，请向分享者索取新链接');
            this.showModal('未找到房间', `<div class="room-choice">
                <p>号码 <strong id="requestedRoom" dir="ltr"></strong> 暂未使用。要用它新建房间吗？</p>
                <button id="confirmCreateRoom" class="btn btn-primary" type="button">新建端到端加密房间</button>
                <p id="compatHint">旧设备请用兼容房。服务器可读，请勿发送敏感内容。</p>
                <button id="confirmCompatRoom" class="btn btn-secondary" type="button" aria-describedby="compatHint">新建兼容房</button>
            </div>`);
            document.getElementById('requestedRoom').textContent = this.displayCode(invitation.roomId);
            const create = mode => { this.closeModal(); this.createNewRoom(invitation.roomId, mode); };
            document.getElementById('confirmCreateRoom').addEventListener('click', () => create('e2ee-v1'));
            document.getElementById('confirmCompatRoom').addEventListener('click', () => create('compat-v1'));
            return false;
        }
        const mode=info.mode || 'legacy',instance=info.room_instance || null;
        if (mode === 'drop-v1') {
            if (invitation.kind !== 'address' || !/^\d{6}$/.test(invitation.roomId)) throw new Error('邀请与取件码不匹配');
            const delivery = await this.requestJSON(this.getApiUrl('drop.php') + '?room=' + invitation.roomId);
            if (delivery.room !== invitation.roomId || delivery.room_instance !== instance) throw new Error('投递记录已变化，请核对取件码');
            this.showDropResult(delivery);
            document.getElementById('roomIdInput').value = '';
            return false;
        }
        if (!['e2ee-v1', 'legacy', 'compat-v1'].includes(mode) || mode !== 'e2ee-v1' && invitation.kind !== 'address') {
            throw new Error('邀请与房间模式不匹配');
        }
        if (mode !== 'legacy' && !/^[a-f0-9]{32}$/.test(instance)) throw new Error('房间实例无效');
        if (mode === 'e2ee-v1' && info.envelopeVersion !== 1) throw new Error('房间加密版本无效');
        const mismatch = invitation.instance && invitation.instance !== instance;
        const room = invitation.roomId;
        const client = this.getOrCreateClientId(room, mode, instance);
        const data = await this.requestJSON(this.getApiUrl('join-room.php'), {method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({room, client_id: client, ua: navigator.userAgent || '', mode,
                room_instance: instance || undefined, envelopeVersion: mode === 'e2ee-v1' ? 1 : undefined})});
        if (data.room !== room || data.mode !== mode || (data.room_instance || null) !== instance ||
            mode === 'compat-v1' && data.encryption?.enabled !== false) throw new Error('房间已变化，请重新进入');
        switching = true;
        this.stopRoomActivity();
        if (this._historyPromise) await this._historyPromise;
        this.releaseMedia();
        this.clearHistoryDisplay();
        this.currentRoom = room;
        this.roomMode = mode;
        this.roomInstance = instance;
        this.clientId = client;
        this.pendingInvitation = invitation.kind === 'password' && !mismatch ? invitation : null;
        // The helper's legacy binding clears the previous scope. Compat never imports a key.
        await window.encryption.activateRoom(room, instance, mode === 'e2ee-v1'
            ? {mode, ...(!mismatch && invitation.key ? {key: invitation.key} : {})} : {mode: 'legacy'});
        if(mismatch || this.pendingInvitation) {
            window.encryption.clearKey();
        }
        if(mismatch) {
            this.pendingInvitation=null;
            this.showNotification('邀请与当前房间实例不匹配，请向分享者索取新链接','error');
        }
        const fresh = typed && mode === 'e2ee-v1' && invitation.kind === 'address' &&
            !mismatch && !this.pendingInvitation && !window.encryption.roomKey;
        await this.finishRoomEntry(data);
        if (this._bindingInvalid) return false;
        requestPair = fresh && !this.hasBoundKey() && !this._checkingKey;
        if(this.pendingInvitation)this.showUnlockDialog();
        return true;
    } catch(error) {
        if(switching){this.stopRoomActivity();this._bindingInvalid=true;window.encryption.clearKey();this.currentRoom=null;this.roomMode=null;this.roomInstance=null;this.clientId=null;this.pendingInvitation=null;this.updateRoomBadge();this.updateEncryptionStatus();}
        throw error;
    } finally {
        this._roomEntryBusy = false;
        if (requestPair) {
            Promise.resolve(window.CipherPair?.request(this)).catch(() => this.showNotification('配对请求未送达，请重试', 'warning'));
        }
    }
};
// Number allocation is server-authoritative. Retry only a definite collision;
// an uncertain response must replay the same identity and local journal.
SecureTransferApp.prototype.randomRoomNumber = function() {
    const number = window.crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
    return String(number).padStart(6, '0');
};

SecureTransferApp.prototype.createExplicitRoom = async function(requestedRoom, mode = 'e2ee-v1') {
    if (this._roomEntryBusy || this._forgetting) return;
    if (!['e2ee-v1', 'compat-v1'].includes(mode)) throw new Error('请选择房间类型');
    this._roomEntryBusy = true;
    try {
        const journalKey = 'cipheroom-pending-create-v1';
        let pending = JSON.parse(sessionStorage.getItem(journalKey) || 'null');
        if (pending && ((pending.mode || 'e2ee-v1') !== mode || requestedRoom && requestedRoom !== pending.room)) {
            const action = pending.mode === 'compat-v1' ? '新建兼容房' : '新建加密房间';
            throw new Error(`上次建房结果未确认，请点“${action}”重试`);
        }
        let data;
        for (let attempt = 0; attempt < 5; attempt++) {
            if (!pending) {
                const room = requestedRoom || this.randomRoomNumber();
                if (!this.validRoomId(room)) throw new Error('房间号格式无效');
                pending = {room, mode, random: !requestedRoom, request_id: this.requestId(), client_id: this.requestId()};
                if (mode === 'e2ee-v1') pending.key = await window.encryption.generateLocalKey();
                const journal = JSON.stringify(pending);
                sessionStorage.setItem(journalKey, journal);
                if (sessionStorage.getItem(journalKey) !== journal) throw new Error('本机无法保存建房记录，尚未创建房间');
            }
            const payload = {room: pending.room, mode, client_id: pending.client_id, request_id: pending.request_id,
                ua: navigator.userAgent || ''};
            if (mode === 'e2ee-v1') {
                if (!pending.key) throw new Error('本机建房记录不完整，未创建房间');
                payload.envelopeVersion = 1;
                // A v1.4 journal has no mode. Replay its original create request without new fields.
                if (pending.mode === 'e2ee-v1' && window.CipherPair) {
                    payload.pair_check = await window.CipherPair.check(pending.room, pending.key);
                }
            }
            try {
                data = await this.requestJSON(this.getApiUrl('create-room.php'), {method: 'POST',
                    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
                break;
            } catch (error) {
                if (error.status !== 409 || error.message !== 'ROOM_EXISTS') throw error;
                sessionStorage.removeItem(journalKey);
                if (!pending.random || requestedRoom) throw new Error('号码已被使用，请重新输入或换一个号码');
                pending = null;
            }
        }
        if (!pending) throw new Error('暂时没有分配到可用号码，请重试');
        if (data?.room !== pending.room || data.mode !== mode || !/^[a-f0-9]{32}$/.test(data.room_instance) ||
            (mode === 'e2ee-v1' ? data.envelopeVersion !== 1 : data.encryption?.enabled !== false)) {
            throw new Error('建房回执不匹配，已保留原记录以便重试');
        }
        localStorage.setItem(this.clientStorageKey(pending.room, mode, data.room_instance), pending.client_id);
        this.stopRoomActivity();
        if (this._historyPromise) await this._historyPromise;
        this.releaseMedia();
        await window.encryption.activateRoom(pending.room, data.room_instance,
            mode === 'compat-v1' ? {mode: 'legacy'} : {mode, key: pending.key});
        this.currentRoom = pending.room;
        this.roomMode = mode;
        this.roomInstance = data.room_instance;
        this.clientId = pending.client_id;
        this.pendingInvitation = null;
        sessionStorage.removeItem(journalKey);
        await this.finishRoomEntry(data);
        return !this._bindingInvalid;
    } finally { this._roomEntryBusy = false; }
};
SecureTransferApp.prototype.forgetCurrentRoom = async function() {
    if(this._forgetting || this._roomEntryBusy || this._clearSyncPending || !this.currentRoom)return;
    if(!confirm('忘记此房间的本机密钥和传输任务并退出？服务器记录不变，已下载的文件不会删除。'))return;
    const room=this.currentRoom,instance=this.roomInstance,client=this.clientId;
    const belongs=task=>task.room===room && (!task.roomInstance || task.roomInstance===instance);
    this._forgetting=true;this.stopRoomActivity();this._historyGeneration=(this._historyGeneration||0)+1;
    this.updateEncryptionStatus();
    try {
        this.voiceSendOnStop=false;
        if(this.voiceRecorder?.state==='recording')this.cancelVoiceRecording();
        for(const track of this.voiceStream?.getTracks() || [])track.stop();
        this.voiceChunks=[];this.voiceStream=null;
        const tasks=(this.transfers || []).filter(belongs);
        for(const task of tasks){task.state='cancelled';task.controller?.abort();task.xhr?.abort();}
        const downloads=[...(this._downloads || [])].filter(job=>job.room===room);
        for(const job of downloads)job.controller.abort();
        // Stop active work first, then include rows from the bounded startup
        // read. Late completions after timeout cannot enqueue anything.
        if(this._restorePromise){
            await this._restorePromise.catch(()=>{this._transferReadFailed=true;});
            for(const row of this.transfers || [])if(belongs(row)&&!tasks.includes(row))tasks.push(row);
        }
        await Promise.allSettled([this._queuePromise,this._historyPromise,...tasks.map(t=>t.preparing),...downloads.map(job=>job.done)]);
        this.stopRoomActivity();this.releaseMedia();
        const cleanup=[];
        for(const output of this._streamOutputs || [])if(output.room===room)cleanup.push(this.releaseOutput(output));
        for(const task of tasks){
            task.finish?.({success:false,error:'已退出房间'});task.finish=null;
            cleanup.push(this.saveTransfer(task,true),this.discardPreparation(task));task.file=null;task.payload=null;task.options={};
        }
        this.transfers=(this.transfers || []).filter(t=>!belongs(t));this.renderTransfers();
        // cleanup({forget:true}) is origin-wide. Remove only this room's IDs and output leases.
        const results=await Promise.allSettled(cleanup);
        this.messageUncertain=null;this.pendingInvitation=null;this._pendingStorageBlocked=false;this._checkingKey=false;
        this._ownMessageIds?.clear();this.voiceCache?.clear();this.messageStatus('');
        for(const id of ['messageInput','roomIdInput','fileInput']){const el=document.getElementById(id);if(el)el.value='';}
        this.closeModal();this.clearHistoryDisplay();this.renderClients([]);this.hideNewMsgToast();
        this.currentRoom=null;this.clientId=null;this.roomInstance=null;this.roomMode=null;this.currentEncryption={enabled:false,key:null};
        this.lastMessageId=0;this.lastClearId=null;
        window.history.replaceState({},'',window.location.pathname+'?room='+encodeURIComponent(room));
        const localErrors=[];
        try {localStorage.removeItem(this.pendingMessageKey(room,client,instance));}catch(error){localErrors.push(error);}
        try {if(JSON.parse(sessionStorage.getItem('cipheroom-pending-create-v1') || 'null')?.room===room)sessionStorage.removeItem('cipheroom-pending-create-v1');}catch(error){localErrors.push(error);}
        try {await window.encryption.forgetRoom(room,instance);}catch(error){localErrors.push(error);}
        this.updateRoomBadge();this.updateEncryptionStatus();this.setSyncStatus('已退出，请输入房间号或邀请链接');
        if(this._transferReadFailed || localErrors.length || results.some(r=>r.status==='rejected' || r.value===false))throw new Error('已退出，但本地清理未完成，请检查存储权限');
        this.showNotification('已忘记此房间，服务器记录未删除','success');
    } finally {this._forgetting=false;}
};

SecureTransferApp.prototype.showUnlockDialog = function() {
    this.showModal('解锁房间','<p>粘贴完整链接或口令邀请。凭据仅在本机处理。</p><label for="unlockLink">完整邀请链接</label><textarea id="unlockLink" rows="3" autocomplete="off" spellcheck="false"></textarea><label for="unlockPassword">邀请口令（仅口令邀请需要）</label><input id="unlockPassword" type="password" autocomplete="off" minlength="8" maxlength="256"><p id="unlockError" role="status"></p><button id="unlockSubmit" class="btn btn-primary" type="button">解锁</button>');
    const input=document.getElementById('unlockLink');if(!input)return;
    if(this.pendingInvitation)input.value=window.location.origin+window.location.pathname+'?room='+encodeURIComponent(this.currentRoom)+'#invite='+this.pendingInvitation.token;
    document.getElementById('unlockSubmit').addEventListener('click',async()=>{
        const errorNode=document.getElementById('unlockError');
        if(this._roomEntryBusy || this._forgetting)return;
        this._roomEntryBusy=true;
        try {
            const invitation=this.parseRoomInput(input.value);
            const probe=await this.probeRoom(invitation.roomId);
            if(!probe.exists || invitation.roomId!==this.currentRoom || probe.room_instance!==this.roomInstance || invitation.instance && invitation.instance!==this.roomInstance)throw new Error('邀请与当前房间不匹配');
            let key=invitation.key;
            if(invitation.kind==='password')key=await window.encryption.unlockInvitation(invitation.token,document.getElementById('unlockPassword').value,{roomId:this.currentRoom,roomInstance:this.roomInstance});
            if(!key)throw new Error('地址不包含密钥，请索取完整链接');
            if(this._historyPromise)await this._historyPromise;
            if(!input.isConnected || this._bindingInvalid)throw new Error('房间已变化，请重新进入');
            await window.encryption.activateRoom(this.currentRoom,this.roomInstance,{mode:'e2ee-v1',key});
            this._checkingKey=true;this.lastMessageId=0;this.clearHistoryDisplay();await this.loadHistory(true);
            if(!this.hasBoundKey() || this._checkingKey)throw new Error('未能验证邀请，请检查网络和密钥');
            this.pendingInvitation=null;this.updateURL();this.closeModal();this.updateEncryptionStatus();
            window.CipherPair?.sync(this);
        } catch(error) {errorNode.textContent='未解锁：'+error.message;this.setKeyState('locked');}
        finally {this._roomEntryBusy=false;}
    });
};

SecureTransferApp.prototype.updateURL = function() {

    if (!this.currentRoom) return;

    const url = new URL(window.location.href);
    url.search='';url.hash='';
    url.searchParams.set('room', this.currentRoom);
    window.history.replaceState({}, '', url);

};


SecureTransferApp.prototype.displayCode = function(room) {
    return String(room).replace(/^(\d{3})(\d{3})$/, '$1 $2');
};

SecureTransferApp.prototype.updateRoomBadge = function() {
    const spoken = document.getElementById('spokenRoom');
    if (!spoken) return;
    const room = this.currentRoom;
    const text = room ? this.displayCode(room) : '—';
    if (spoken.textContent !== text) spoken.textContent = text;
    spoken.classList.toggle('long-code', text.length > 8);
    document.getElementById('roomLabel').textContent = this.roomMode === 'compat-v1' ? '兼容房' : '房间号';
};



SecureTransferApp.prototype.shareLink = async function(kind='full',opts={}) {
    if(!this.currentRoom || this._forgetting || this._roomEntryBusy)throw new Error('房间尚未就绪');
    if(this.roomMode!=='e2ee-v1')kind='address';
    if(kind!=='address' && (this._checkingKey || !this.hasBoundKey()))throw new Error('请先解锁房间');
    const room=this.currentRoom,instance=this.roomInstance;
    const link=await window.encryption.makeShareLink(kind,opts);
    if(room!==this.currentRoom || instance!==this.roomInstance || this._forgetting)throw new Error('房间已切换');
    return link;
};

SecureTransferApp.prototype.copyRoomLink = async function(link) {

    if (!this.currentRoom) {

        this.showNotification('当前没有房间', 'error');

        return;

    }

    try {
        const canonical=link || await this.shareLink(!this._checkingKey && this.hasBoundKey()?'full':'address');
        const ok=await this.copyToClipboard(canonical);
        this.showNotification(ok?'房间链接已复制':'复制失败，请在分享窗口手动复制',ok?'success':'error');
    } catch(error) {this.showNotification(error.message,'error');}

};



SecureTransferApp.prototype.joinOrCreateRoom = async function() {
    if (this._roomEntryBusy || !this.guardRoomChange()) return;
    const input = document.getElementById('roomIdInput');
    const raw = input.value.trim().replace(/^(\d{3})[\s-]+(\d{3})$/, '$1$2');
    if (!raw) {
        input.focus();
        this.showNotification('请输入房间号、取件码或邀请链接', 'info');
        return;
    }
    // Only a deliberate, bare ID entry can initiate online pairing. A pasted
    // invitation, URL navigation, or restoring an existing key never does.
    const typed = /^[a-zA-Z0-9]{3,12}$/.test(raw);
    if (!typed) input.value = '';
    try {
        const joined = await this.enterInvitation(raw, typed);
        if (joined) input.blur();
        return joined;
    } catch (error) { this.showNotification(error.message, 'error'); }
};

SecureTransferApp.prototype.createNewRoom = async function(room, mode) {
    if (this._roomEntryBusy || !this.guardRoomChange()) return;
    try { return await this.createExplicitRoom(room, mode); }
    catch (error) {
        if (!this.currentRoom) this.setKeyState('error', error.message);
        this.showNotification(error.message, 'error');
    }
};









// Secondary actions menu to keep header clean
SecureTransferApp.prototype.setupMoreMenu = function() {
    try {
        const headerActions = document.querySelector('.header .header-content .header-actions');
        if (!headerActions || document.getElementById('moreMenuBtn')) return;
        const btn = document.createElement('button');
        btn.id = 'moreMenuBtn';
        btn.className = 'btn-icon';
        btn.title = '更多';
        btn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor"><path d="M12,8A2,2 0 1,1 10,6A2,2 0 0,1 12,8M12,14A2,2 0 1,1 10,12A2,2 0 0,1 12,14M12,20A2,2 0 1,1 10,18A2,2 0 0,1 12,20Z"/></svg>';
        const menu = document.createElement('div');
        menu.className = 'more-menu';
        menu.style.display = 'none';
        menu.innerHTML = [
            '<button type="button" class="more-item" data-action="refresh">刷新</button>',
            '<button type="button" class="more-item" data-action="theme">切换主题</button>',
            '<button type="button" class="more-item" data-action="clear">清空房间</button>'
        ].join('');
        const wrapper = document.createElement('div');
        wrapper.className = 'more-menu-wrap';
        wrapper.appendChild(btn);
        wrapper.appendChild(menu);
        headerActions.appendChild(wrapper);
        const toggleMenu = (show) => { menu.style.display = show ? 'block' : 'none'; };
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleMenu(menu.style.display !== 'block');
        });
        document.addEventListener('click', () => toggleMenu(false));
        menu.addEventListener('click', (e) => {
            const t = e.target.closest('.more-item');
            if (!t) return;
            const act = t.dataset.action;
            toggleMenu(false);
            if (act === 'refresh') this.loadHistory(true);
            if (act === 'theme') this.toggleTheme();
            if (act === 'clear') this.clearRoom();
        });
    } catch (_) {}
};

// Optimistic append to history to avoid perceived delays
SecureTransferApp.prototype.addLocalMessage = function(id, text, timestampSec) {
    try {
        const historyList = document.getElementById('historyList');
        if (!historyList) return;
        if (document.querySelector(`[data-id="${id}"]`)) return;
        const container = document.createElement('div');
        container.className = 'history-item message own';
        container.setAttribute('data-id', id);
        const timeStr = this.formatTime(typeof timestampSec === 'number' ? timestampSec : Math.floor(Date.now()/1000));
        const safeHtml = this.linkifyText(text || '');
        const encryptedNow = !!(this.currentEncryption && this.currentEncryption.enabled);
        container.innerHTML = `
            <div class="message-bubble">
                <div class="bubble-content message-content" dir="auto">${safeHtml}</div>
            </div>
            <div class="message-meta">
                <span class="message-time">${timeStr}</span>
                <span class="message-encryption ${encryptedNow ? 'encrypted' : ''}">
                    <svg class="icon" viewBox="0 0 24 24" fill="currentColor">
                        <path d="${encryptedNow ? 'M12,17A2,2 0 0,0 14,15C14,13.89 13.1,13 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z' : 'M19,20H5V4H7V7H17V4H19M12,2A1,1 0 0,1 13,3A1,1 0 0,1 12,4A1,1 0 0,1 11,3A1,1 0 0,1 12,2M19,2H14.82C14.4,0.84 13.3,0 12,0C10.7,0 9.6,0.84 9.18,2H5A2,2 0 0,0 3,4V20A2,2 0 0,0 5,22H19A2,2 0 0,0 21,20V4A2,2 0 0,0 19,2Z'}"/>
                    </svg>
                    ${encryptedNow ? '已加密' : '未加密'}
                </span>
            </div>
        `;
        this.copyMessageButton(container, text);
        historyList.appendChild(container);
        this.scrollToBottom();
    } catch (_) {}
};
// Copy text to clipboard with fallback
SecureTransferApp.prototype.copyToClipboard = async function(text) {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (_) {}
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
    } catch (_) {
        return false;
    }
};
// Floating toast for new incoming messages when not at bottom
SecureTransferApp.prototype.ensureNewMsgToast = function() {
    if (this._newMsgToast) return;
    const el = document.createElement('div');
    el.className = 'new-msg-toast';
    el.style.display = 'none';
    el.innerHTML = '<span class="dot"></span><span class="text">有新消息</span>';
    el.addEventListener('click', () => {
        try { this.scrollToBottom(); } catch (_) {}
        this.hideNewMsgToast();
    });
    document.body.appendChild(el);
    this._newMsgToast = el;
};
SecureTransferApp.prototype.showNewMsgToast = function(count) {
    try {
        this.ensureNewMsgToast();
        const el = this._newMsgToast; if (!el) return;
        const text = el.querySelector('.text');
        if (text) text.textContent = (count && count > 1) ? (String(count) + " 条新消息") : "有新消息";
    } catch (_) {}
};
SecureTransferApp.prototype.hideNewMsgToast = function() {
    try { if (this._newMsgToast) this._newMsgToast.style.display = 'none'; } catch (_) {}
};

// Ensure helpers exist regardless of class method state
SecureTransferApp.prototype.isNearBottom = function(el) {
    if (!el) return true;
    return (el.scrollTop + el.clientHeight) >= (el.scrollHeight - 40);
};

SecureTransferApp.prototype.scrollToBottom = function() {
    try {
        const el = document.getElementById('historyList');
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    } catch (_) {}
};

// Override toast message setter to safe ASCII
SecureTransferApp.prototype.showNewMsgToast = function(count) {
    try {
        this.ensureNewMsgToast();
        const el = this._newMsgToast; if (!el) return;
        const text = el.querySelector('.text');
        if (text) text.textContent = (count && count > 1) ? (String(count) + ' new messages') : 'New message';
        el.style.display = 'flex';
    } catch (_) {}
};







// 客户端定时器管理
SecureTransferApp.prototype.startClientsTickerTimer = function() {
    // 清除现有定时器
    if (this.clientsTickerTimer) {
        clearInterval(this.clientsTickerTimer);
        this.clientsTickerTimer = null;
    }

    // 创建新的定时器
    this.clientsTickerTimer = setInterval(() => {
        try {
            const nowSec = Math.floor(Date.now() / 1000) + (this.serverTimeDeltaSec || 0);
            document.querySelectorAll('#clientsList .client-item').forEach(el => {
                const joined = Number(el.getAttribute('data-joined') || 0);
                if (!joined) return;

                let diff = Math.max(0, nowSec - joined);

                // 防止时间跳跃
                if (diff > 86400) { // 超过24小时，可能是时间同步问题
                    return; // 跳过这个更新
                }

                const rel = diff < 60 ? `${diff}s` :
                           diff < 3600 ? `${Math.floor(diff / 60)}m` :
                           `${Math.floor(diff / 3600)}h${Math.floor((diff % 3600) / 60)}m`;

                const ago = el.querySelector('.ago');
                if (ago) {
                    ago.textContent = `已在线 ${rel}`;
                }
            });
        } catch (err) {
            console.warn('客户端时长更新失败:', err);
        }
    }, 15000); // 每15秒更新一次
};

// 停止客户端定时器
SecureTransferApp.prototype.stopClientsTickerTimer = function() {
    if (this.clientsTickerTimer) {
        clearInterval(this.clientsTickerTimer);
        this.clientsTickerTimer = null;
    }
};

// 跟随系统外观开关
SecureTransferApp.prototype.toggleFollowSystem = function() {
    try {
        const saved = localStorage.getItem('theme') || 'auto';
        if (saved === 'auto') {
            // 关闭自动：锁定当前实际外观
            const eff = document.documentElement.getAttribute('data-theme') || 'light';
            this.applyTheme(eff === 'dark' ? 'dark' : 'light');
            const btn = document.getElementById('systemThemeBtn');
            if (btn) btn.textContent = '跟随系统外观：未启用';
        } else {
            // 开启自动：跟随系统
            this.applyTheme('auto');
            const btn = document.getElementById('systemThemeBtn');
            if (btn) btn.textContent = '跟随系统外观：已启用';
        }
    } catch (err) {
        console.warn('切换系统主题失败:', err);
    }
};
