// Online admission only. The spoken number locates a room, never derives its key.
// Use the existing local libsodium sealed-box implementation and the room key helper.
(() => {
    'use strict';
    const panel = () => document.getElementById('pairPanel');
    const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
    // The relay stores a verifier, not the credential used to approve or reject.
    const grant = (room, key) => digest(`cipheroom:pair:v1:${room}:${key}`);
    const check = async (room, key) => digest(await grant(room, key));
    async function comparison(s, id, recipient) {
        const hash = await digest([s.room, s.instance, id, recipient].join(':'));
        const digits = String(parseInt(hash.slice(0, 12), 16) % 1000000).padStart(6, '0');
        return digits.slice(0, 3) + ' ' + digits.slice(3);
    }
    let current;
    function active(s) {
        return s === current && s.app.currentRoom === s.room && s.app.roomInstance === s.instance &&
            s.app.clientId === s.client && s.app.roomMode === 'e2ee-v1' && !s.app._bindingInvalid && !s.app._forgetting;
    }
    function post(s, action, fields = {}) {
        return s.app.requestJSON(s.app.getApiUrl('pair.php'), {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({room:s.room, client_id:s.client, room_instance:s.instance,
                mode:'e2ee-v1', envelopeVersion:1, action, ...fields})
        });
    }
    function clearPanel() {
        const el = panel();
        if (el) { el.hidden = true; el.textContent = ''; }
    }
    function release(s) {
        if (s.keys) window.sodium.memzero(s.keys.privateKey);
        s.keys = null;
        clearTimeout(s.timer);
    }
    function stop() {
        const s = current;
        current = null;
        clearPanel();
        if (!s) return;
        release(s);
        if (s.waiting) post(s, 'cancel', {ticket:s.ticket}).catch(() => {}); // expiry also clears abandoned requests
    }
    function show(s, label, code, buttons = []) {
        if (!active(s)) return;
        const el = panel();
        el.textContent = '';
        const copy = document.createElement('span');
        copy.textContent = label;
        if (code) {
            const strong = document.createElement('strong');
            strong.id = 'pairCheck'; strong.textContent = code;
            copy.appendChild(strong);
        }
        el.appendChild(copy);
        for (const [id, text, click, primary] of buttons) {
            const button = document.createElement('button');
            button.type = 'button'; button.id = id; button.textContent = text;
            button.className = primary ? 'btn btn-primary' : 'btn btn-quiet';
            button.onclick = () => { if (active(s) && button.isConnected) click(); };
            el.appendChild(button);
        }
        el.hidden = false;
    }
    function schedule(s, fn, delay) {
        if (!active(s)) return;
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { if (active(s)) fn(s); }, delay);
    }
    function retry(s, message) {
        if (!active(s)) return;
        release(s);
        if (s.waiting) post(s, 'cancel', {ticket:s.ticket}).catch(() => {});
        s.waiting = false;
        show(s, message, null, [['pairRetry','重新申请',() => request(s.app),true]]);
    }
    async function answer(s, item, approve) {
        if (s.deciding || s.app._roomEntryBusy || !s.app.hasBoundKey() || s.app._checkingKey) return;
        clearTimeout(s.timer);
        s.deciding = true;
        const sodium = window.sodium;
        try {
            show(s, approve ? '正在批准配对…' : '正在拒绝申请…');
            await sodium.ready;
            if (!active(s) || !s.app.hasBoundKey()) return;
            const key = window.encryption.exportKey();
            const fields = {id:item.id, grant:await grant(s.room,key)};
            if (!active(s) || s.app._roomEntryBusy || !s.app.hasBoundKey()) return;
            if (approve) {
                const raw = sodium.from_base64(key, sodium.base64_variants.ORIGINAL);
                try { fields.box = sodium.to_hex(sodium.crypto_box_seal(raw, sodium.from_hex(item.public))); }
                finally { sodium.memzero(raw); }
            }
            await post(s, approve ? 'approve' : 'reject', fields);
            if (active(s)) s.app.showNotification(approve ? '已批准，请等待对方进入' : '已拒绝配对','success');
        } catch (_) {
            if (active(s)) s.app.showNotification('配对申请已变化或网络不可用，请重新核对','error');
        } finally {
            if (active(s)) {
                s.deciding = false; s.shown = null; clearPanel(); schedule(s, inbox, 400);
            }
        }
    }
    async function inbox(s) {
        if (s.deciding) return;
        if (!s.app.hasBoundKey() || s.app._checkingKey || s.app._roomEntryBusy || document.hidden) {
            schedule(s, inbox, 2500); return;
        }
        try {
            const {pending} = await post(s, 'inbox');
            if (!active(s) || s.deciding) return;
            const item = pending[0];
            if (!item) {
                if (s.shown) clearPanel();
                s.shown = null;
            } else if (item.id !== s.shown) {
                const code = await comparison(s, item.id, item.public);
                if (!active(s) || s.deciding || !s.app.hasBoundKey()) return;
                s.shown = item.id;
                show(s, '有设备申请加入。请核对两端数字，仅同意认识的设备', code, [
                    ['pairReject','拒绝',() => answer(s,item,false)],
                    ['pairApprove','一致，允许',() => answer(s,item,true),true]
                ]);
            }
        } catch (err) {
            if (err.message === 'PAIR_NOT_AVAILABLE') return; // older encrypted room
            if (active(s) && s.shown && !s.deciding) { clearPanel(); s.shown = null; }
        }
        if (!s.deciding) schedule(s, inbox, 2400);
    }
    async function receive(s, data) {
        const sodium = window.sodium;
        if (data.state !== 'approved' || !s.keys) throw Error();
        const raw = sodium.crypto_box_seal_open(sodium.from_hex(data.box), s.keys.publicKey, s.keys.privateKey);
        if (!raw || raw.length !== 32) throw Error();
        const key = sodium.to_base64(raw, sodium.base64_variants.ORIGINAL);
        sodium.memzero(raw);
        if (await check(s.room,key) !== s.check) throw Error();
        if (!active(s) || !s.waiting || s.app.hasBoundKey()) return;
        if (s.app._roomEntryBusy) { schedule(s, status, 600); return; }
        s.waiting = false;
        release(s);
        // Reuse normal invitation admission. The fragment is parsed locally, never navigated to.
        const url = new URL(location.pathname, location.origin);
        url.searchParams.set('room', s.room);
        url.hash = new URLSearchParams({key,instance:s.instance,v:'1'}).toString();
        show(s, '已获批准，正在进入…');
        let joined;
        try {
            joined = await s.app.enterInvitation(url.href);
        } catch (_) {
            // Before switching, a failed lookup/join leaves the locked view active.
            // After switching, the app owns the new view and its error reporting.
            if (active(s)) retry(s, '对方已允许，但进入失败，请重新申请');
            else if (!s.app.currentRoom) s.app.showNotification('配对未完成，请重新进入房间','error');
            return;
        }
        if (joined && s.app.currentRoom === s.room && s.app.roomInstance === s.instance && s.app.hasBoundKey()) {
            s.app.showNotification('配对成功，可以互传了','success');
        } else if (active(s)) retry(s, '房间已变化，请重新申请');
    }
    async function status(s) {
        if (!s.waiting) return;
        if (s.app.hasBoundKey()) { sync(s.app); return; }
        if (Date.now() >= s.deadline) { retry(s, '配对已过期，请让对方保持页面打开'); return; }
        try {
            const data = await post(s, 'status', {ticket:s.ticket});
            if (!active(s) || !s.waiting) return;
            if (data.id !== s.id || data.check !== s.check) throw Error();
            if (data.state === 'waiting') { schedule(s, status, 1200); return; }
            if (data.state === 'rejected') { s.waiting = false; retry(s, '对方已拒绝本次配对'); return; }
            await receive(s, data);
        } catch (error) {
            if (!active(s) || !s.waiting) return;
            if (error.name === 'TypeError' || error.name === 'AbortError') {
                if (s.waiting && s.keys) { schedule(s, status, 2200); return; }
            }
            retry(s, '配对未完成，请确认双方仍在同一房间');
        }
    }
    function begin(app) {
        stop();
        if (!app.currentRoom || app.roomMode !== 'e2ee-v1' || !app.roomInstance || !panel()) return null;
        current = {app,room:app.currentRoom,instance:app.roomInstance,client:app.clientId};
        return current;
    }
    function sync(app) {
        const s = begin(app);
        if (!s) return;
        if (app.hasBoundKey()) schedule(s, inbox, 600);
        else if (!app.pendingInvitation) show(s, '房间已锁定，可向在线设备申请加入', null,
            [['pairRequest','申请配对',() => request(app),true]]);
    }
    async function request(app) {
        if (app.hasBoundKey() || app.pendingInvitation || app._forgetting) return;
        const s = begin(app);
        if (!s) return;
        const sodium = window.sodium;
        try {
            show(s, '正在申请配对…');
            await sodium.ready;
            if (!active(s)) return;
            s.keys = sodium.crypto_box_keypair();
            s.ticket = hex(crypto.getRandomValues(new Uint8Array(32)));
            const recipient = sodium.to_hex(s.keys.publicKey);
            s.waiting = true;
            const data = await post(s, 'request', {ticket:s.ticket,public:recipient});
            if (!active(s)) return;
            if (data.state !== 'waiting' || data.id !== await digest(s.ticket)) throw Error();
            s.id = data.id; s.check = data.check;
            s.deadline = Date.now() + 1000 * data.ttl;
            const code = await comparison(s, s.id, recipient);
            show(s, '等待对方允许，请核对两端数字', code, [
                ['pairCancel','取消',() => retry(s,'已取消配对')]
            ]);
            schedule(s, status, 1000);
        } catch (err) {
            if (!active(s)) return;
            if (err.message === 'PAIR_NOT_AVAILABLE') {
                release(s); s.waiting = false; show(s,'旧版房间请使用完整邀请链接'); return;
            }
            retry(s, err.status === 429 ? '申请太频繁，请稍后再试' : '暂时无法配对，请稍后重试或使用完整邀请');
        }
    }
    window.CipherPair = {sync, stop, request, check};
})();
