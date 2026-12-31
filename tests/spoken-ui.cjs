'use strict';
// Real, disposable origin, like lite-compat.cjs. Each page gets its own storage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.CIPHEROOM_TEST_URL;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'isolated loopback origin required');
const errors = [];
async function open(browser, path = '/', width = 320, init) {
  const page = await browser.newPage({viewport: {width, height: 640}});
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.name));
  await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  if (init) await page.addInitScript(init);
  await page.goto(origin + path);
  return page;
}
async function ready(page, mode, room = null) {
  await page.waitForFunction(([mode, room]) => typeof app !== 'undefined' && app?.pollInterval &&
    !app._roomEntryBusy && app.roomMode === mode && (!room || app.currentRoom === room), [mode, room]);
}
async function layout(page, selectors) {
  const broken = await page.evaluate(ids => {
    const invalid = [];
    if (document.documentElement.scrollWidth > innerWidth) invalid.push('document');
    for (const id of ids) {
      const el = document.querySelector(id);
      const r = el?.getBoundingClientRect();
      if (!r?.height || r.left < 0 || r.right > innerWidth + .5 || r.top < 0 || r.bottom > innerHeight + .5 ||
          el.scrollWidth > el.clientWidth + 1 || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) invalid.push(id);
    }
    return invalid;
  }, selectors);
  assert.deepEqual(broken, [], 'controls must be fully visible, unobscured and unclipped');
}
async function typeCode(page, code, enter = true) {
  await page.fill('#roomIdInput', code);
  if (enter) await page.press('#roomIdInput', 'Enter');
  else await page.click('#joinRoomBtn');
}
async function download(page, selector, name, bytes) {
  const event = page.waitForEvent('download');
  await page.click(selector);
  const file = await event;
  assert.equal(file.suggestedFilename(), name);
  assert.ok(fs.readFileSync(await file.path()).equals(bytes), 'download bytes differ');
  return new URL(file.url());
}
async function send(from, to, text) {
  const posted = from.waitForResponse(r => r.url().endsWith('/send-message.php'));
  await from.fill('#messageInput', text);
  await from.press('#messageInput', 'Enter');
  assert.equal((await (await posted).json()).success, true);
  for (const [page, side] of [[from, 'own'], [to, 'other']]) {
    const row = page.locator('.history-item.' + side + ' .message-content').filter({hasText: text});
    await row.waitFor();
    assert.equal(await row.count(), 1);
  }
}
async function compatibility(browser, a) {
  const created = a.waitForResponse(r => r.url().endsWith('/create-room.php'));
  await a.click('#newCompatBtn');
  const reply = await (await created).json();
  assert(reply.success && reply.data.mode === 'compat-v1');
  await a.waitForFunction(() => !app._roomEntryBusy);
  assert(await a.isVisible('#compatNotice'), 'server-readable notice must be visible');
  assert.match(await a.innerText('#compatNotice'), /服务器可读.*敏感/);
  assert(await a.isDisabled('#encryptionBtn'));
  assert(await a.isEnabled('#sendBtn'));
  assert.equal(await a.locator('#pairPanel').isVisible(), false);
  const code = await a.innerText('#spokenRoom');
  assert.match(code, /^\d{3} \d{3}$/);
  const room = code.replace(' ', '');
  await ready(a, 'compat-v1', room);
  const b = await open(browser, '/', 768);
  await ready(b, 'e2ee-v1');
  await typeCode(b, code, false);
  await ready(b, 'compat-v1', room);
  assert(await b.isVisible('#compatNotice'));
  assert(await b.isDisabled('#encryptionBtn'));
  await send(a, b, '先进入再互传');
  await send(b, a, 'مرحبا 123');
  await a.reload();
  await ready(a, 'compat-v1', room);
  await a.locator('.history-item.other .message-content').filter({hasText: 'مرحبا 123'}).waitFor();
  const name = 'sample.azw3', bytes = Buffer.from([1, 2, 3, 255, 0, 4]);
  const upload = a.waitForResponse(r => r.url().endsWith('/upload.php'));
  await a.setInputFiles('#fileInput', {name, mimeType: 'application/octet-stream', buffer: bytes});
  assert((await (await upload).json()).success, 'compat upload');
  await download(b, '.history-item.other .download-btn', name, bytes);
  const late = await open(browser, '/?room=' + room);
  await ready(late, 'compat-v1', room);
  assert.equal(await late.locator('.history-item').count(), 0);
  await send(a, late, '加入后的记录');
  assert.equal(await late.locator('.history-item').count(), 1);
  await typeCode(b, 'Compat222');
  await b.click('#confirmCompatRoom');
  await ready(b, 'compat-v1', 'Compat222');
  assert.equal(await b.innerText('#spokenRoom'), 'Compat222');
  await b.close(); await late.close();
  console.log('PASS compat: separate room, text both directions, refresh, original bytes, join baseline, custom code');
}
async function delivery(browser) {
  const sender = await open(browser), receiver = await open(browser);
  await Promise.all([ready(sender, 'e2ee-v1'), ready(receiver, 'e2ee-v1')]);
  const name = '临时投递-123456789012345678901234567890.txt', bytes = Buffer.from('only this file\0');
  await sender.click('#dropBtn');
  assert(await sender.isVisible('#dropFile'), 'standalone delivery needs its own file input');
  assert.match(await sender.innerText('#modalBody'), /服务器可读.*敏感/);
  await sender.setInputFiles('#dropFile', {name, mimeType: 'text/plain', buffer: bytes});
  const posted = sender.waitForResponse(r => r.url().endsWith('/drop.php') && r.request().method() === 'POST');
  await sender.click('#dropSubmit');
  assert((await (await posted).json()).success, 'single-file delivery');
  const code = await sender.innerText('#dropCode');
  assert.match(code, /^\d{3} \d{3}$/);
  await layout(sender, ['#dropCode', '#dropDownload']);
  await sender.close();
  const room = code.replace(' ', '');
  const calls = [];
  receiver.on('request', req => {
    const url = new URL(req.url());
    if (url.searchParams.get('room') === room || req.postData()?.includes(`"room":"${room}"`)) calls.push(url.pathname);
  });
  const previous = await receiver.innerText('#spokenRoom');
  await typeCode(receiver, code);
  await receiver.waitForSelector('#dropDownload');
  assert.match(await receiver.innerText('#modalBody'), /临时投递-.*\.txt/);
  assert.equal(await receiver.locator('#modalBody a').count(), 1);
  assert.equal(await receiver.innerText('#spokenRoom'), previous);
  assert.equal(await receiver.locator('#historyList .history-item').count(), 0);
  // Chromium can dispatch direct downloads outside page.on('request').
  const url = await download(receiver, '#dropDownload', name, bytes);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/api/download.php');
  assert.equal(url.searchParams.get('room'), room);
  assert.match(url.searchParams.get('room_instance'), /^[a-f0-9]{32}$/);
  assert.deepEqual(calls.filter(p => p !== '/api/download.php'), ['/api/room-info.php', '/api/drop.php']);
  await receiver.press('#modalClose', 'Escape');
  assert(await receiver.isHidden('#modal'));
  await receiver.close();
  console.log('PASS delivery: sender closed, one lookup, no room join or history, original filename and bytes');
}
async function fallback(browser) {
  const modern = await open(browser, '/', 360, () => { window.WebAssembly = undefined; });
  await ready(modern, 'e2ee-v1');
  assert(await modern.evaluate(() => typeof WebAssembly === 'undefined' && app.hasBoundKey()));
  await modern.fill('#messageInput', '纯 JS 兼容性');
  await modern.click('#sendBtn');
  await modern.locator('.history-item.own .message-content').filter({hasText: '纯 JS 兼容性'}).waitFor();
  await modern.close();
  console.log('PASS no WebAssembly: full mode, encrypted room, real send');
  for (const [missing, target] of [['fetch', '/lite.html'], ['FormData', '/api/basic.php'], ['script', '/api/basic.php']]) {
    const page = await browser.newPage({javaScriptEnabled: missing !== 'script'});
    const scripts = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith('.js')) scripts.push(url.pathname);
      return route.continue();
    });
    if (missing !== 'script') await page.addInitScript(k => {window[k] = undefined;}, missing);
    await page.goto(origin + '/?room=009831');
    await page.waitForURL(url => url.pathname === target, {timeout: 5000});
    assert.deepEqual(scripts, [], 'legacy must not fetch full scripts');
    if (missing !== 'script') assert.equal(new URL(page.url()).searchParams.get('room'), '009831');
    await page.goto(origin + '/?room=009831#invite=synthetic');
    if (missing === 'script') await page.waitForURL(url => url.pathname === target, {timeout: 5000});
    else await page.locator('#viewFallback').waitFor({timeout: 5000});
    const url = new URL(page.url());
    assert(url.pathname === '/' || (!url.search && !url.hash), 'do not forward credentials');
    assert.deepEqual(scripts, []);
    await page.close();
  }
  console.log('PASS entry: ES5, no FormData, no JS, no invitation forwarding or modern script fetch');
}
async function oldJournal(browser) {
  const page = await open(browser);
  await ready(page, 'e2ee-v1');
  const ok = await page.evaluate(async () => {
    const room = 'a1b2c3d4e5f60718', journal = 'cipheroom-pending-create-v1';
    const old = {room, key: await window.encryption.generateLocalKey(),
      client_id: app.requestId(), request_id: app.requestId()};
    localStorage.setItem('clientId-' + room, old.client_id);
    sessionStorage.setItem(journal, JSON.stringify(old));
    const response = await fetch('api/create-room.php', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({room,client_id:old.client_id,request_id:old.request_id,ua:navigator.userAgent || '',
        mode:'e2ee-v1',envelopeVersion:1})});
    const committed = await response.json();
    if (!committed.success) throw Error('pre-upgrade create failed');
    await app.createExplicitRoom();
    return app.currentRoom === room && app.roomInstance === committed.data.room_instance &&
      app.hasBoundKey() && !sessionStorage.getItem(journal);
  });
  assert.equal(ok,true);
  await page.close();
  console.log('PASS upgrade: lost v1.4 create receipt replays the original room');
}
async function main() {
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const a = await open(browser);
    await ready(a, 'e2ee-v1');
    assert(await a.evaluate(() => /^\d{6}$/.test(app.currentRoom)), 'default ID must be six decimal digits');
    const number = await a.innerText('#spokenRoom');
    assert.match(number, /^\d{3} \d{3}$/);
    assert.equal(number.replace(' ', ''), await a.evaluate(() => app.currentRoom));
    assert.equal(await a.inputValue('#roomIdInput'), '');
    assert.equal(await a.getAttribute('#roomIdInput', 'inputmode'), 'numeric');
    for (const [width, height] of [[320, 640], [768, 800], [1440, 900], [640, 360]]) {
      await a.setViewportSize({width, height});
      await a.waitForFunction(() => document.querySelector('#app').clientHeight === innerHeight);
      await layout(a, ['#spokenRoom', '#roomIdInput', '#joinRoomBtn', '#copyRoomBtn', '#newCompatBtn', '#dropBtn', '#sendBtn', '#uploadArea']);
    }
    await a.setViewportSize({width: 320, height: 640});
    await a.click('#roomKeyboardBtn');
    assert.equal(await a.getAttribute('#roomIdInput', 'inputmode'), 'text');
    assert(await a.evaluate(() => document.activeElement.id === 'roomIdInput'));
    await typeCode(a, 'office');
    await a.waitForSelector('#confirmCreateRoom');
    assert(await a.isVisible('#confirmCompatRoom'));
    await a.click('#confirmCreateRoom');
    await ready(a, 'e2ee-v1', 'office');
    assert.equal(await a.innerText('#spokenRoom'), 'office');
    await typeCode(a, '111', false);
    await a.click('#confirmCreateRoom');
    await ready(a, 'e2ee-v1', '111');
    const code = number === '001 008' ? '001 009' : '001 008';
    await typeCode(a, code);
    await a.click('#confirmCreateRoom');
    await ready(a, 'e2ee-v1', code.replace(' ', ''));
    assert.equal(await a.innerText('#spokenRoom'), code);
    console.log('PASS spoken: six digits, leading zeros, custom IDs, Enter, responsive controls');
    await compatibility(browser, a);
    await a.close();
    await delivery(browser);
    await fallback(browser);
    await oldJournal(browser);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
