'use strict';
// Adapted from app-regression.cjs and asymmetric-delivery-fix/{repro,recovery}.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.CIPHEROOM_TEST_URL;
assert(origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'disposable loopback URL required');
let browser;
let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`PASS browser ${name}`);
}
async function ready(page, room) {
  await page.goto(`${origin}/?room=${room}`, {waitUntil: 'networkidle'});
  await page.waitForFunction(r => typeof app !== 'undefined' && app.currentRoom === r && app.clientId && app.pollInterval, room);
  await page.evaluate(() => app.loadHistory(true));
}
async function send(page, text) {
  const response = page.waitForResponse(r => r.url().endsWith('/send-message.php') && r.request().method() === 'POST');
  await page.locator('#messageInput').fill(text);
  await page.locator('#sendBtn').click();
  const result = await (await response).json();
  assert.equal(result.success, true);
  await page.waitForFunction(() => !app.messageSending);
  return result.data.id;
}
async function receive(page, text) {
  // No manual history refresh: prove the ordinary polling path delivers.
  await page.getByText(text, {exact: true}).waitFor({timeout: 12000});
  assert.equal(await page.getByText(text, {exact: true}).count(), 1);
}
(async () => {
  const errors = [];
  try {
    browser = await chromium.launch({headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage']});
    const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
    for (const context of contexts) {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
    }
    // Keep these v1.3 journeys on actual existing legacy rooms. The current UI
    // explicitly probes instead of creating a room when a visitor mistypes its ID.
    for (const room of ['browserold', 'browsernew']) {
      const result = await fetch(`${origin}/api/client-ping.php`, {method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({room, client_id: 'legacy_seed_client', ua: 'legacy fixture'})}).then(r => r.json());
      assert.equal(result.success, true);
      assert.equal(result.data.mode, 'legacy');
      assert.equal(result.data.latest_message_id, 0);
    }
    const a = await contexts[0].newPage(), b = await contexts[1].newPage();
    await check('late-join-bidirectional', async () => {
      await ready(b, 'browserold');
      assert.equal(await send(b, 'seed one'), 1);
      assert.equal(await send(b, 'seed two'), 2);
      await ready(a, 'browserold');
      assert.equal(await a.evaluate(() => app.clientJoinBaseline), 2);
      await send(a, 'old A to B'); await receive(b, 'old A to B');
      await send(b, 'old B to A'); await receive(a, 'old B to A');
    });
    await check('cross-room-refresh-does-not-pollute-baseline', async () => {
      await a.locator('#roomIdInput').fill('browsernew');
      await a.locator('#joinRoomBtn').click();
      await a.waitForFunction(() => app.currentRoom === 'browsernew');
      await a.waitForLoadState('networkidle');
      await ready(b, 'browsernew');
      await a.reload({waitUntil: 'networkidle'});
      await a.waitForFunction(() => app.clientId && app.pollInterval);
      assert.equal(await a.evaluate(() => app.clientJoinBaseline), 0);
      assert.equal(await a.evaluate(() => app.getStoredClientBaseline()), 0);
      assert.equal(await send(b, 'new B to A'), 1); await receive(a, 'new B to A');
      assert.equal(await send(a, 'new A to B'), 2); await receive(b, 'new A to B');
    });
    await check('previously-polluted-stored-baseline-recovers', async () => {
      const identity = await a.evaluate(() => {
        localStorage.setItem(app.getClientBaselineStorageKey(), '9'); return app.clientId;
      });
      await a.reload({waitUntil: 'networkidle'});
      await a.waitForFunction(() => app.clientId && app.pollInterval);
      assert.equal(await a.evaluate(() => app.clientId), identity);
      assert.equal(await a.evaluate(() => app.clientJoinBaseline), 0);
      assert.equal(await a.evaluate(() => app.getStoredClientBaseline()), 0);
      await send(b, 'after polluted baseline'); await receive(a, 'after polluted baseline');
    });
    await check('real-file-input-byte-exact-download', async () => {
      const bytes = Buffer.from('opaque regression bytes\x00\xff', 'latin1');
      const response = a.waitForResponse(r => /\/(upload|resumable-upload)\.php$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
      await a.locator('#fileInput').setInputFiles({name: 'regression.txt', mimeType: 'text/plain', buffer: bytes});
      assert.equal((await (await response).json()).success, true);
      let file;
      for (let i = 0; i < 100; i++) {
        const result = await fetch(`${origin}/api/get-history.php?room=browsernew`).then(r => r.json());
        file = result.data.history.find(e => e.type === 'file');
        if (file) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert(file, 'actual file history must be committed');
      // Exercise the application's normal download path; server bytes are opaque.
      await b.locator('.history-item.file').waitFor({timeout: 12000});
      assert.equal(await b.locator('.history-item.file').count(), 1);
      const download = b.waitForEvent('download');
      await b.locator('.download-btn').first().click();
      const saved = await download;
      assert.equal(saved.suggestedFilename(), 'regression.txt');
      assert.deepEqual(fs.readFileSync(await saved.path()), bytes);
    });
    await check('clear-epoch-ordinary-polling', async () => {
      const previous = await fetch(`${origin}/api/get-history.php?room=browsernew`).then(r => r.json());
      const maximum = Math.max(...previous.data.history.map(e => e.id));
      const cleared = await a.evaluate(async () => (await fetch('api/clear-room.php', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({room: app.currentRoom, client_id: app.clientId})
      })).json());
      assert.equal(cleared.success, true);
      await a.evaluate(() => app.loadHistory(true));
      assert.equal(await send(a, 'first after clear'), maximum + 1);
      await receive(b, 'first after clear');
      assert.equal(await b.getByText('new B to A', {exact: true}).count(), 0);
      assert.equal(await b.locator('.history-item.file').count(), 0);
    });
    await check('IME-and-keyboard-admission', async () => {
      const result = await a.evaluate(() => {
        const input = document.querySelector('#messageInput');
        const original = app.sendMessage; let calls = 0; app.sendMessage = () => calls++;
        const key = options => input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true, ...options}));
        try {
          key({isComposing: true}); key({shiftKey: true});
          input.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true})); key({});
          const composing = calls;
          input.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true}));
          key({keyCode: 229, which: 229}); const legacy = calls;
          key({}); return {composing, legacy, plain: calls};
        } finally { app.sendMessage = original; }
      });
      assert.deepEqual(result, {composing: 0, legacy: 0, plain: 1});
    });
    await check('no-runtime-errors', async () => assert.deepEqual(errors, []));
    console.log(JSON.stringify({suite: 'browser-core', passed}));
  } finally {
    if (browser) await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
