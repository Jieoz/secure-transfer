'use strict';
// Two simulated older clients, not a claim of real Kindle support.
const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {chromium} = require('playwright');
const origin = process.env.CIPHEROOM_TEST_URL;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'isolated loopback origin required');
const liteURL = `${origin}/lite.html`, basicURL = `${origin}/api/basic.php`;
const errors = [];

async function client(browser, scripted) {
  const page = await browser.newPage({javaScriptEnabled: scripted, viewport: {width: 320, height: 640}});
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  if (scripted) await page.addInitScript(() => {
    window.fetch = window.URLSearchParams = window.Promise = undefined;
  });
  return page;
}

async function info(room) {
  const body = await fetch(`${origin}/api/room-info.php?room=${room}`).then(r => r.json());
  assert.equal(body.success, true);
  return body.data;
}

async function narrow(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '320px horizontal overflow');
  assert.match(await page.locator('body').innerText(), /服务器可读/);
}

async function closed(page) {
  assert(await page.isDisabled('#sendBtn'));
  assert(await page.isDisabled('#upBtn'));
  assert(await page.isHidden('#file'));
  assert.equal(await page.locator('#msgs li').count(), 0);
}

async function fallback(page) {
  await page.goto(`${liteURL}?room=009031`);
  await page.locator('noscript a[href="api/basic.php"]').click();
  assert.equal(page.url(), basicURL);
  await closed(page);
  await page.fill('#room', '01');
  await page.click('#joinBtn');
  assert.match(await page.innerText('#status'), /有效号码/);
  assert.equal(await page.locator('#createBtn').count(), 0);
  await narrow(page);
}

async function missing(lite, basic) {
  await lite.goto(`${liteURL}?room=009%20031`);
  assert.equal((await lite.inputValue('#room')).replace(/ /g, ''), '009031');
  await lite.click('#joinBtn');
  await lite.locator('#createBtn').waitFor();
  await closed(lite);
  assert.equal((await info('009031')).exists, false);
  await narrow(lite);
  const reply = await basic.goto(`${basicURL}?room=009031`);
  assert.equal(reply.status(), 200);
  assert.equal(await basic.locator('script').count(), 0);
  await basic.locator('#createBtn').waitFor();
  await closed(basic);
  assert.equal((await info('009031')).exists, false);
  await narrow(basic);
  await basic.click('#createBtn');
  await basic.locator('#sendBtn:enabled').waitFor();
  const clientId = await basic.locator('input[name=client_id]').first().inputValue();
  assert.match(clientId, /^[0-9a-f]{32}$/);
  assert.match(await basic.locator('input[name=request_id]').first().inputValue(), /^[0-9a-f]{32}$/);
  await basic.click('#sendBtn');
  assert.match(await basic.innerText('body'), /请输入文字/);
  assert.equal(await basic.locator('input[name=client_id]').first().inputValue(), clientId);
  assert.equal((await info('009031')).mode, 'compat-v1');
  await lite.click('#joinBtn');
  await lite.locator('#sendBtn:enabled').waitFor();
}

async function refresh(page) {
  await page.click('#refreshBtn');
  await page.locator('#sendBtn:enabled').waitFor();
}

async function text(from, to, message) {
  await from.fill('#text', message);
  await from.click('#sendBtn');
  for (const page of [from, to]) {
    if (page === to) await refresh(page);
    const item = page.locator('#msgs li').filter({hasText: message});
    await item.waitFor();
    assert.equal(await item.count(), 1);
    assert((await item.textContent()).includes(message));
    await narrow(page);
  }
}

function sample(name) {
  const plain = name.endsWith('.txt');
  return {name, mimeType: plain ? 'text/plain' : 'application/octet-stream',
    buffer: Buffer.concat([Buffer.from(`旧设备\n${name}`), plain ? Buffer.alloc(0) : Buffer.from([0, 128, 255])])};
}

async function download(page, file, selector, room, instance) {
  const link = page.locator(selector).filter({hasText: file.name});
  await link.waitFor();
  const url = new URL(await link.getAttribute('href'), page.url());
  assert.equal(url.origin + url.pathname, `${origin}/api/download.php`);
  assert.equal(url.searchParams.get('room'), room);
  assert.equal(url.searchParams.get('room_instance'), instance);
  assert(url.searchParams.get('file'));
  const done = page.waitForEvent('download');
  await link.click();
  const saved = await done;
  assert.equal(saved.suggestedFilename(), file.name);
  assert.deepEqual(await readFile(await saved.path()), file.buffer);
  await narrow(page);
}

async function transfer(from, to, name, instance) {
  const file = sample(name);
  await from.setInputFiles('#file', file);
  await from.click('#upBtn');
  await from.locator('#msgs a').filter({hasText: name}).waitFor();
  await refresh(to);
  await download(to, file, '#msgs a', '009031', instance);
}

async function rejectedUpload(basic) {
  const before = await basic.locator('#msgs li').allTextContents();
  await basic.setInputFiles('#file', {name: 'unknown.xyz', mimeType: 'application/x-not-supported', buffer: Buffer.from('test')});
  await basic.click('#upBtn');
  assert.match(await basic.innerText('body'), /上传失败|不支持的文件类型/);
  assert(await basic.isEnabled('#sendBtn'), 'file selection error must not lose the room');
  assert.deepEqual(await basic.locator('#msgs li').allTextContents(), before);
}

async function delivery(lite, basic) {
  const file = sample('单独取件.azw3'), body = new FormData();
  body.append('file', new Blob([file.buffer], {type: file.mimeType}), file.name);
  const response = await fetch(`${origin}/api/drop.php`, {method: 'POST', body});
  assert(response.ok, `drop upload HTTP ${response.status}`);
  const result = await response.json();
  assert.equal(result.success, true, result.error);
  const {room, room_instance: instance} = result.data;
  assert.match(room, /^\d{6}$/);
  await lite.fill('#text', '切换到取件后不应显示');
  await lite.click('#sendBtn');
  await lite.locator('#msgs li').filter({hasText: '切换到取件后不应显示'}).waitFor();
  for (const page of [lite, basic]) {
    await page.fill('#room', room.slice(0, 3) + ' ' + room.slice(3));
    await page.click('#joinBtn');
    await page.locator('#dropDownload').waitFor();
    assert.equal(await page.locator('#msgs li').count(), 1);
    assert.equal(await page.locator('#sendBtn:enabled, #upBtn:enabled').count(), 0);
    await download(page, file, '#dropDownload', room, instance);
  }
  await basic.goto(`${basicURL}?room=${room}`);
  await download(basic, file, '#dropDownload', room, instance);
}

async function otherEntries(browser, lite, basic) {
  await basic.goto(`${basicURL}?room=009031`);
  await basic.locator('#sendBtn:enabled').waitFor();
  assert.equal(await basic.locator('#msgs li').count(), 0, 'late join must not reveal history');
  const created = await fetch(`${origin}/api/create-room.php`, {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({room: 'secureold',
      client_id: 'testclientbasic', request_id: 'create_request_basic', mode: 'e2ee-v1', envelopeVersion: 1})}).then(r => r.json());
  assert.equal(created.success, true);
  await basic.goto(`${basicURL}?room=secureold`);
  assert.match(await basic.innerText('#status'), /加密.*完整版/);
  await closed(basic);
  assert.equal(await basic.locator('#createBtn').count(), 0);
  assert.equal((await info('secureold')).mode, 'e2ee-v1');
  for (const page of [lite, basic]) {
    await page.click('#newBtn');
    await page.locator('#sendBtn:enabled').waitFor();
    const id = await page.inputValue('#room');
    assert.match(id, /^\d{6}$/);
    assert.equal((await info(id)).mode, 'compat-v1');
    assert((await page.innerText('#status')).includes(id.slice(0, 3) + ' ' + id.slice(3)));
  }
  const old = await client(browser, true);
  await old.addInitScript(() => {window.FormData = undefined;});
  await old.goto(`${liteURL}?room=009031`);
  await old.click('#joinBtn');
  await old.locator('#sendBtn:enabled').waitFor();
  assert(await old.isDisabled('#upBtn'));
  assert.equal(await old.locator('#msgs li').count(), 0);
  await old.locator('a[href="api/basic.php"]').first().waitFor();
  await old.close();
}

async function main() {
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const lite = await client(browser, true), basic = await client(browser, false);
    await fallback(basic);
    await missing(lite, basic);
    await text(lite, basic, 'Lite → 无脚本 <原文> & ' + 'L'.repeat(100));
    await text(basic, lite, '无脚本 → Lite 中文回信');
    const instance = (await info('009031')).room_instance;
    assert.match(instance, /^[0-9a-f]{32}$/);
    await transfer(lite, basic, '笔记 & 记录.txt', instance);
    await rejectedUpload(basic);
    await transfer(basic, lite, 'book.mobi', instance);
    await transfer(lite, basic, '文档' + 'p'.repeat(84) + '.prc', instance);
    await transfer(basic, lite, '阅读.azw3', instance);
    await otherEntries(browser, lite, basic);
    await delivery(lite, basic);
    assert.deepEqual(errors, []);
    console.log('PASS old browser: explicit creation, Lite ↔ JS-off text and file bytes, pickup, entry guards');
  } finally { await browser.close(); }
}
main().catch(e => {console.error(e); process.exitCode = 1;});
