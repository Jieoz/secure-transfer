// Browser-owned keys. No helper below performs network I/O.
class E2EEncryption {
    constructor() {
        this.isSupported = this.checkSupport();
        this.keyPair = null;
        this.roomKey = null;
        this.keyBase64 = null;
        this.activeRoomId = null;
        this.mode = 'legacy';
        this.roomInstance = null;
        this.remembered = false;
        this.activation = 0;
        this.maxEncryptSize = 32 * 1024 * 1024;
    }
    checkSupport() { return !!(window.crypto && crypto.subtle && crypto.getRandomValues && typeof TextEncoder !== 'undefined' && typeof TextDecoder !== 'undefined'); }
    requireSupport() { if (!this.isSupported) throw new Error('浏览器不支持加密功能'); }
    validateRoomId(id) { return typeof id === 'string' && (/^\d{6}$/.test(id) || /^[a-zA-Z0-9]{3,12}$/.test(id) || /^[a-zA-Z]+-[a-f0-9]{6}$/.test(id) || /^[a-f0-9]{16}$/.test(id)); }
    validateScope(room, instance) {
        if (!this.validateRoomId(room) || typeof instance !== 'string' || !/^[a-f0-9]{32}$/.test(instance)) throw new Error('房间或实例无效');
    }
    scope(room = this.activeRoomId, instance = this.roomInstance) { this.validateScope(room, instance); return `cipheroom:key:v1:${room}:${instance}`; }
    arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer); let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary);
    }
    base64ToArrayBuffer(base64) { const binary = atob(base64); return Uint8Array.from(binary, c => c.charCodeAt(0)).buffer; }
    rawKey(value) {
        if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new Error('密钥必须是32字节Base64');
        const raw = this.base64ToArrayBuffer(value);
        if (raw.byteLength !== 32 || this.arrayBufferToBase64(raw) !== value) throw new Error('密钥格式无效');
        return raw;
    }
    async loadKey(value) { this.requireSupport(); return crypto.subtle.importKey('raw', this.rawKey(value), {name:'AES-GCM'}, true, ['encrypt','decrypt']); }
    async generateLocalKey() { this.requireSupport(); return this.arrayBufferToBase64(crypto.getRandomValues(new Uint8Array(32))); }
    async generateRoomKey(roomId) { return this.importRoomKey(await this.generateLocalKey(), {roomId}); }
    async importRoomKey(value, options = {}) {
        const roomId = options.roomId || this.activeRoomId;
        if (roomId !== null && !this.validateRoomId(roomId)) throw new Error('房间无效');
        const activation = ++this.activation;
        const key = await this.loadKey(value); // Commit only after successful validation/import.
        if (activation !== this.activation) throw new Error('房间已切换');
        if (value !== this.keyBase64) this.remembered = false;
        if (roomId !== this.activeRoomId) { this.roomInstance = null; this.remembered = false; }
        this.roomKey = key; this.keyBase64 = value; this.activeRoomId = roomId;
        return key;
    }
    exportKey() { return this.keyBase64 || null; }
    async exportRoomKey() { return this.exportKey(); }
    clearKey() { this.activation++; this.roomKey = null; this.keyBase64 = null; this.remembered = false; }
    getActiveRoomId() { return this.activeRoomId; }
    status() { return {ready:!!this.roomKey, remembered:this.remembered}; }
    async activateRoom(roomId, roomInstance, options = {}) {
        const mode = options.mode;
        if (!this.validateRoomId(roomId) || !['legacy','e2ee-v1'].includes(mode)) throw new Error('房间模式无效');
        const activation = ++this.activation;
        if (mode === 'legacy') {
            if (this.mode !== mode || this.activeRoomId !== roomId || this.roomInstance !== roomInstance) this.clearKey();
            this.activeRoomId = roomId; this.roomInstance = roomInstance || null; this.mode = mode;
            return this.status();
        }
        const scope = this.scope(roomId, roomInstance);
        let raw, remembered = false, key = null;
        try {
            const local = localStorage.getItem(scope);
            raw = options.key !== undefined ? options.key : (sessionStorage.getItem(scope) || local);
            if (options.key !== undefined || raw !== null) key = await this.loadKey(raw);
            if (activation !== this.activation) throw new Error('房间已切换');
            remembered = !!(key && local === raw);
            if (key) sessionStorage.setItem(scope, raw);
            // A supplied replacement must not silently resurrect an older remembered key.
            if (options.key !== undefined && local !== null && local !== raw) localStorage.removeItem(scope);
        } catch (_) { throw new Error('密钥导入或本地保存失败，请检查浏览器存储权限'); }
        this.activeRoomId = roomId; this.roomInstance = roomInstance; this.mode = mode;
        this.roomKey = key; this.keyBase64 = key ? raw : null; this.remembered = remembered;
        return this.status();
    }
    async rememberKey(remember) {
        if (typeof remember !== 'boolean' || this.mode !== 'e2ee-v1' || !this.roomKey || !this.keyBase64) throw new Error('没有可保存的房间密钥');
        const scope = this.scope();
        try {
            sessionStorage.setItem(scope, this.keyBase64);
            if (remember) localStorage.setItem(scope, this.keyBase64); else localStorage.removeItem(scope);
        } catch (_) { throw new Error('密钥保存失败，请检查浏览器存储权限'); }
        this.remembered = remember;
        return this.status();
    }
    async forgetRoom(roomId = this.activeRoomId, roomInstance = this.roomInstance) {
        const active = roomId === this.activeRoomId && roomInstance === this.roomInstance;
        if (active) this.clearKey();
        if (!roomInstance && this.mode === 'legacy') return;
        const scope = this.scope(roomId, roomInstance);
        let failed = false;
        for (const name of ['sessionStorage','localStorage']) { try { window[name].removeItem(scope); } catch (_) { failed = true; } }
        if (failed) throw new Error('本地密钥清除失败，请检查浏览器存储权限');
    }
    requireKey() { this.requireSupport(); if (!this.roomKey) throw new Error('房间已锁定，请先导入密钥'); }
    async seal(bytes) {
        this.requireKey(); const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt({name:'AES-GCM',iv}, this.roomKey, bytes);
        const combined = new Uint8Array(12 + data.byteLength); combined.set(iv); combined.set(new Uint8Array(data),12); return combined;
    }
    async open(bytes) { this.requireKey(); return crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},this.roomKey,bytes.slice(12)); }
    async encryptMessage(message) {
        const {mode, roomKey} = this;
        try {
            const data = this.arrayBufferToBase64(await this.seal(new TextEncoder().encode(message)));
            if (roomKey !== this.roomKey || mode !== this.mode) throw new Error('房间已切换');
            return {encrypted:true,data,...(this.mode === 'e2ee-v1' ? {envelopeVersion:1} : {})};
        } catch (_) { if (mode === 'e2ee-v1' || mode !== this.mode) throw new Error('消息加密失败，未发送明文'); return {encrypted:false,data:message}; }
    }
    async decryptMessage(message) {
        if (!message.encrypted) { if (this.mode === 'e2ee-v1') throw new Error('拒绝未加密消息'); return message.data; }
        if (!this.roomKey || !this.isSupported) { if (this.mode === 'e2ee-v1') throw new Error('房间已锁定'); return message.data; }
        try { return new TextDecoder().decode(await this.open(this.base64ToArrayBuffer(message.data))); }
        catch (_) { if (this.mode === 'e2ee-v1') throw new Error('消息解密失败'); return '【解密失败】'; }
    }
    async encryptFile(file) {
        const {mode, roomKey} = this;
        try {
            this.requireKey();
            if (file.size > this.maxEncryptSize) throw new Error('请使用流式文件加密');
            const bytes = await file.arrayBuffer();
            if (roomKey !== this.roomKey || mode !== this.mode) throw new Error('房间已切换');
            const data = new File([await this.seal(bytes)],file.name+'.encrypted',{type:'application/octet-stream'});
            if (roomKey !== this.roomKey || mode !== this.mode) throw new Error('房间已切换');
            return {encrypted:true,data,originalName:file.name,originalType:file.type,originalSize:file.size,...(this.mode === 'e2ee-v1' ? {envelopeVersion:1} : {})};
        } catch (_) { if (mode === 'e2ee-v1' || mode !== this.mode) throw new Error('文件加密失败，未发送明文'); return {encrypted:false,data:file}; }
    }
    async decryptFile(file, originalName, originalType) {
        if (!this.roomKey || !this.isSupported) { if (this.mode === 'e2ee-v1') throw new Error('房间已锁定'); return file; }
        try {
            const bytes = file && typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : file instanceof ArrayBuffer ? file : await new Blob([file]).arrayBuffer();
            return new Blob([await this.open(bytes)],{type:originalType || 'application/octet-stream'});
        } catch (_) { if (this.mode === 'e2ee-v1') throw new Error('文件解密失败'); return null; }
    }
    password(value) { if (typeof value !== 'string' || value.length < 8 || value.length > 256) throw new Error('口令长度必须为8至256个字符'); }
    // MDN SubtleCrypto.deriveKey PBKDF2 example: fixed versioned parameters.
    // https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey#pbkdf2_derive_aes_key_from_password
    async passwordKey(password, salt) {
        this.password(password); this.requireSupport();
        const material = await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
        return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:100000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    }
    tokenEncode(obj) { return this.arrayBufferToBase64(new TextEncoder().encode(JSON.stringify(obj))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
    parseToken(token) {
        if (typeof token !== 'string' || token.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('邀请格式无效');
        let obj;
        try { obj = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(this.base64ToArrayBuffer(token.replace(/-/g,'+').replace(/_/g,'/')))); }
        catch (_) { throw new Error('邀请格式无效'); }
        const fields = ['v','room','instance','kdf','hash','iterations','cipher','salt','iv','data'];
        if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length !== fields.length || !fields.every(k=>Object.prototype.hasOwnProperty.call(obj,k)) || obj.v !== 1 || obj.kdf !== 'PBKDF2' || obj.hash !== 'SHA-256' || obj.iterations !== 100000 || obj.cipher !== 'AES-GCM') throw new Error('邀请版本或参数无效');
        this.validateScope(obj.room,obj.instance);
        for (const [field,len] of [['salt',16],['iv',12],['data',48]]) {
            const v = obj[field];
            if (typeof v !== 'string' || v.length !== 4*Math.ceil(len/3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) throw new Error('邀请字段无效');
            let raw; try { raw = this.base64ToArrayBuffer(v); } catch (_) { throw new Error('邀请字段无效'); }
            if (raw.byteLength !== len || this.arrayBufferToBase64(raw) !== v) throw new Error('邀请字段无效');
        }
        return obj;
    }
    async makeShareLink(kind = 'full', opts = {}) {
        if (!['address','full','password'].includes(kind)) throw new Error('分享类型无效');
        if (!this.validateRoomId(this.activeRoomId)) throw new Error('房间无效');
        const url = new URL(opts.baseUrl || window.location.href, window.location.href);
        if (!['http:','https:'].includes(url.protocol)) throw new Error('链接协议无效');
        url.username = ''; url.password = ''; url.search = ''; url.hash = ''; url.searchParams.set('room',this.activeRoomId);
        if (kind === 'address' || this.mode === 'legacy') return url.href;
        this.requireKey(); this.validateScope(this.activeRoomId,this.roomInstance);
        if (kind === 'full') { url.hash = new URLSearchParams({key:this.keyBase64,instance:this.roomInstance,v:'1'}).toString(); return url.href; }
        this.password(opts.password);
        const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
        const obj = {v:1,room:this.activeRoomId,instance:this.roomInstance,kdf:'PBKDF2',hash:'SHA-256',iterations:100000,cipher:'AES-GCM',salt:this.arrayBufferToBase64(salt),iv:this.arrayBufferToBase64(iv)};
        const aad = new TextEncoder().encode(JSON.stringify({v:1,room:obj.room,instance:obj.instance}));
        const roomKey = this.roomKey;
        const raw = this.rawKey(this.keyBase64);
        const wrappingKey = await this.passwordKey(opts.password,salt);
        obj.data = this.arrayBufferToBase64(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},wrappingKey,raw));
        if (roomKey !== this.roomKey) throw new Error('房间已切换，请重新分享');
        url.hash = 'invite='+this.tokenEncode(obj); return url.href;
    }
    readInvitation(input) {
        if (typeof input !== 'string' || !input || input.length > 8192) throw new Error('邀请链接无效');
        const tokenOnly = /^[A-Za-z0-9_-]+$/.test(input);
        const fragmentOnly = input.startsWith('#');
        const url = new URL(fragmentOnly || tokenOnly ? window.location.href : input,window.location.href);
        if (!['http:','https:'].includes(url.protocol)) throw new Error('邀请链接无效');
        if (url.searchParams.has('key') || url.searchParams.has('invite')) throw new Error('密钥只能放在链接片段中');
        if (!tokenOnly && !fragmentOnly && url.searchParams.getAll('room').length !== 1) throw new Error('房间参数无效');
        const hash = new URLSearchParams(tokenOnly ? 'invite='+input : fragmentOnly ? input.slice(1) : url.hash.slice(1));
        if (hash.has('invite')) {
            if ([...hash.keys()].length !== 1) throw new Error('邀请字段无效');
            const token = hash.get('invite'), obj = this.parseToken(token);
            if (!fragmentOnly && !tokenOnly && url.searchParams.get('room') !== obj.room) throw new Error('邀请房间不匹配');
            return {roomId:obj.room,instance:obj.instance,kind:'password',token};
        }
        const roomId = url.searchParams.get('room');
        if (!this.validateRoomId(roomId)) throw new Error('房间无效');
        if (hash.has('key')) {
            if ([...hash.keys()].length !== 3 || hash.get('v') !== '1' || !hash.has('instance')) throw new Error('邀请版本或字段无效');
            const key = hash.get('key'), instance = hash.get('instance'); this.rawKey(key); this.validateScope(roomId,instance);
            return {roomId,instance,kind:'full',key};
        }
        if ([...hash.keys()].length) throw new Error('邀请片段无效');
        return {roomId,instance:null,kind:'address'};
    }
    async unlockInvitation(token, password, {roomId,roomInstance} = {}) {
        const obj = this.parseToken(token); this.validateScope(roomId,roomInstance);
        if (obj.room !== roomId || obj.instance !== roomInstance) throw new Error('邀请与房间实例不匹配');
        this.password(password);
        try {
            const aad = new TextEncoder().encode(JSON.stringify({v:1,room:obj.room,instance:obj.instance}));
            const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:this.base64ToArrayBuffer(obj.iv),additionalData:aad},await this.passwordKey(password,this.base64ToArrayBuffer(obj.salt)),this.base64ToArrayBuffer(obj.data));
            const raw = this.arrayBufferToBase64(data); this.rawKey(raw); return raw;
        } catch (_) { throw new Error('口令错误或邀请已损坏，未解锁房间'); }
    }
    generateRoomId() { let id=''; const digits='123456789'; for(let i=0;i<6;i++) id+=digits[Math.floor(Math.random()*9)]; return id; }
    async initializeRoom(roomOverride) {
        const url = new URL(window.location.href); const roomId = roomOverride || url.searchParams.get('room') || this.generateRoomId();
        if (!this.validateRoomId(roomId)) throw new Error('房间无效');
        if (this.activeRoomId !== roomId) { this.clearKey(); this.roomInstance = null; this.activeRoomId = roomId; }
        if (!url.searchParams.get('room')) { url.searchParams.set('room',roomId); window.history.replaceState({},'',url.pathname+url.search+url.hash); }
        return {roomId,hasEncryption:!!this.roomKey};
    }
    getShareLink() { const url = new URL(window.location.href); url.search='';url.hash='';url.username='';url.password='';if(this.activeRoomId)url.searchParams.set('room',this.activeRoomId);return url.href; }
    getEncryptionStatus() { return {enabled:!!(this.isSupported && this.roomKey),reason:!this.isSupported?'浏览器不支持加密功能':this.roomKey?'房间加密已启用':'加密密钥未加载',icon:this.isSupported&&this.roomKey?'lock':'warning'}; }
    canEncryptFile(file) { return this.isSupported && this.roomKey && file.size <= this.maxEncryptSize; }
    formatFileSize(bytes) { if(bytes===0)return '0 B';const i=Math.floor(Math.log(bytes)/Math.log(1024));return parseFloat((bytes/Math.pow(1024,i)).toFixed(2))+' '+['B','KB','MB','GB'][i]; }
}
window.encryption = new E2EEncryption();
