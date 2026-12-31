'use strict';
// Start every client on the very same page. No UA spoofing, preset rooms or tokens.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const origin = process.env.CIPHEROOM_TEST_URL;
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);
const home = origin + '/';
const errors = [];
async function open(browser, edition) {
  const p = await browser.newPage({javaScriptEnabled: edition !== 'basic', viewport:{width:320,height:640}});
  p.setDefaultTimeout(13000);
  p.on('pageerror', e => errors.push([edition,e.name]));
  await p.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) { errors.push([edition,'offsite']); return r.abort(); }
    if (edition !== 'full' && /\/libsodium[^/]*\.js$/.test(url.pathname)) errors.push([edition,'large script']);
    return r.continue();
  });
  if (edition === 'lite') await p.addInitScript(() => { window.fetch = window.Promise = window.URLSearchParams = undefined; });
  if (edition === 'forms') await p.addInitScript(() => { window.FormData = undefined; });
  await p.goto(home, {waitUntil:'commit'});
  if (edition === 'full') {
    await p.waitForFunction(() => typeof app !== 'undefined' && app?.hasBoundKey?.() && !app._roomEntryBusy);
  } else {
    await p.waitForURL(edition === 'lite' ? /\/lite\.html(?:\?|$)/ : /\/api\/basic\.php(?:\?|$)/);
    await p.locator('#room').waitFor();
    assert.match(await p.innerText('body'), /服务器可读/);
  }
  return p;
}
async function enter(p, number) {
  assert.match(number, /^\d{3} \d{3}$/);
  await p.fill('#room',number.replace(' ',''));
  await p.click('#joinBtn');
}
async function retrieve(p, link, file) {
  assert.equal(await link.count(),1);
  const done = p.waitForEvent('download');
  await link.click();
  const d = await done;
  assert.equal(d.suggestedFilename(),file.name);
  assert.deepEqual(await fs.readFile(await d.path()),file.buffer);
}
async function main() {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const basic = await open(browser,'basic'), lite = await open(browser,'lite');
    const modern = await open(browser,'full');
    await modern.click('#newCompatBtn');
    await modern.waitForFunction(() => app.roomMode==='compat-v1' && !app._roomEntryBusy);
    const number = await modern.innerText('#spokenRoom');
    for (const p of [basic,lite]) { await enter(p,number); await p.locator('#sendBtn:enabled').waitFor(); }
    const file = {name:'书本.mobi',mimeType:'application/x-mobipocket-ebook',buffer:Buffer.from([2,8,120,255,3,0])};
    const sent = modern.waitForResponse(r => r.url().endsWith('/upload.php'));
    await modern.setInputFiles('#fileInput',file);
    assert.equal((await (await sent).json()).success,true);
    for (const p of [basic,lite]) {
      await p.click('#refreshBtn');
      const link = p.locator('#msgs a').filter({hasText:file.name});
      await link.waitFor();
      await retrieve(p,link,file);
    }
    for (const [p,name] of [[basic,'原生表单.txt'],[lite,'旧浏览器.txt']]) {
      const back = {name,mimeType:'text/plain',buffer:Buffer.from('回信：'+name)};
      await p.setInputFiles('#file',back);
      await p.click('#upBtn');
      const row = modern.locator('.history-item.other').filter({hasText:name});
      await row.waitFor();
      await retrieve(modern,row.locator('.download-btn'),back);
      await p.fill('#text',name); await p.click('#sendBtn');
      const msg = modern.locator('.history-item.other .message-content').filter({hasText:name});
      await msg.waitFor(); assert.equal(await msg.count(),1);
    }
    await modern.fill('#messageInput','收到两份回信');await modern.click('#sendBtn');
    await modern.locator('.history-item.own .message-content').filter({hasText:'收到两份回信'}).waitFor();
    for(const p of [basic,lite]) {
      await p.click('#refreshBtn');
      const msg=p.locator('#msgs li').filter({hasText:'收到两份回信'});
      await msg.waitFor();assert.equal(await msg.count(),1);
    }
    await modern.click('#dropBtn');
    const drop = {name:'稍后取.azw3',mimeType:'application/vnd.amazon.ebook',buffer:Buffer.from([0,5,17,255])};
    await modern.setInputFiles('#dropFile',drop);await modern.click('#dropSubmit');
    const code = await modern.innerText('#dropCode');
    await modern.close();
    const forms = await open(browser,'forms');
    for(const p of [basic,lite,forms]) {
      await enter(p,code);
      await p.locator('#dropDownload').waitFor();
      assert.equal(await p.locator('#msgs li').count(),1);
      assert.equal(await p.locator('#msgs a').count(),1);
      await retrieve(p,p.locator('#dropDownload'),drop);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS one URL: full ↔ ES5 / no JS, visible text, byte-exact file downloads, closed sender → late pickup incl. no FormData');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e.name,e.message.split('\n')[0],e.stack.split('\n').filter(l=>l.includes('cross-edition.cjs:')).slice(0,3));process.exitCode=1;});
