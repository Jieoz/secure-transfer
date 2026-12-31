'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const origin = process.env.CIPHEROOM_TEST_URL;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'isolated loopback origin required');
async function main() {
  const result = await fetch(`${origin}/api/create-room.php`, {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({room: 'liteblocked',
      client_id: 'testclientlite', request_id: 'create_request_lite', mode: 'e2ee-v1', envelopeVersion: 1})}).then(r => r.json());
  assert.equal(result.success, true);
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const page = await browser.newPage();
    const sent = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/')) sent.push(url.pathname);
      return route.continue();
    });
    await page.goto(`${origin}/lite.html?room=liteblocked`);
    await page.click('#joinBtn');
    await page.waitForFunction(() => /完整版|已进入房间/.test(document.getElementById('status').textContent));
    assert.match(await page.locator('#status').textContent(), /端到端.*完整版/);
    assert(await page.locator('#sendBtn').isDisabled());
    assert(await page.locator('#upBtn').isDisabled());
    assert.deepEqual(sent, ['/api/room-info.php']);
    await page.fill('#room', 'litelegacy');
    await page.click('#joinBtn');
    await page.locator('#createBtn').waitFor({timeout: 5000});
    assert(await page.locator('#sendBtn').isDisabled());
    assert.deepEqual(sent, ['/api/room-info.php', '/api/room-info.php']);
    await page.click('#createBtn');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已进入房间'));
    assert(await page.locator('#sendBtn').isEnabled());
    await page.fill('#text', 'legacy fixture');
    const posted = page.waitForResponse(r => r.url().endsWith('/send-message.php'));
    await page.click('#sendBtn');
    assert.equal((await (await posted).json()).success, true);
    await page.locator('#msgs li').filter({hasText: 'legacy fixture'}).first().waitFor();
    // An actual pre-mode room is not the same as a newly created compatibility room.
    const peer = {room: 'oldplain', client_id: 'old_plain_fixture'};
    const post = (endpoint, body) => fetch(`${origin}/api/${endpoint}.php`, {method:'POST',
      headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)}).then(r => r.json());
    assert.equal((await post('client-ping', peer)).data.mode, 'legacy');
    const plain = await post('set-encryption', {...peer, action: 'disable'});
    assert.equal(plain.data.encryption.enabled, false);
    await page.goto(`${origin}/lite.html?room=${peer.room}`);
    await page.click('#joinBtn');
    await page.locator('#sendBtn:enabled').waitFor();
    assert.equal((await post('send-message', {...peer, request_id:'old_plain_message',
      message:{encrypted:false,data:'from old version'}})).success, true);
    await page.click('#refreshBtn');
    await page.locator('#msgs li').filter({hasText:'from old version'}).waitFor();
    await page.fill('#text','from lite'); await page.click('#sendBtn');
    await page.locator('#msgs li').filter({hasText:'from lite'}).waitFor();
    const history = await fetch(`${origin}/api/get-history.php?${new URLSearchParams(peer)}`).then(r=>r.json());
    assert.deepEqual(history.data.history.at(-1).content, {encrypted: false, data: 'from lite'});
    assert.deepEqual(errors, []);
    console.log('PASS lite: encrypted rooms stay closed; compatibility and actual legacy rooms exchange text');
  } finally { await browser.close(); }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
