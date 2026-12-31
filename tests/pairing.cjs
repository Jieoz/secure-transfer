'use strict';
// Two unrelated profiles. The only data copied between them are the visible digits.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const origin = process.env.CIPHEROOM_TEST_URL;
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);

async function main() {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  const errors = [], packets = [];
  async function page(width) {
    const p = await browser.newPage({viewport:{width,height:760}});
    p.setDefaultTimeout(14000);
    p.on('pageerror', e=>errors.push(e.name));
    await p.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url());
      if (url.origin!==origin) { errors.push('external'); return route.abort(); }
      if (url.pathname.startsWith('/api/')) packets.push(url.search+'\n'+(req.postData()||''));
      return route.continue();
    });
    return p;
  }
  const ready = p=>p.waitForFunction(()=>typeof app!=='undefined' && app?.currentRoom && app.pollInterval && !app._roomEntryBusy && app.hasBoundKey() && !document.querySelector('#sendBtn').disabled);
  async function send(from,to,text) {
    await from.fill('#messageInput',text);
    await from.click('#sendBtn');
    const row=to.locator('.history-item.message .message-content').filter({hasText:text});
    await row.waitFor();assert.equal(await row.count(),1);
  }
  try {
    const host=await page(320), peer=await page(768), link=await page(360);
    await Promise.all([host.goto(origin),peer.goto(origin)]);
    await Promise.all([ready(host),ready(peer)]);
    const number=await host.evaluate(()=>{
      const node=document.querySelector('#spokenRoom') || document.querySelector('#roomIdInput');
      const r=node.getBoundingClientRect();
      if(r.x<0||r.right>innerWidth||r.height<1||node.scrollWidth>node.clientWidth+1)return '';
      return node.textContent || node.value;
    });
    assert.ok(/^\d{3}\s\d{3}$/.test(number.trim()),'six spoken digits must be completely visible in two groups');
    const room=number.replace(/\s/g,'');
    await link.goto(`${origin}/?room=${room}`);
    await link.waitForFunction(()=>typeof app!=='undefined' && app?.currentRoom && !app._roomEntryBusy && app.keyState==='locked');
    assert.equal(await link.isDisabled('#sendBtn'),true);
    assert.equal(packets.some(body=>body.includes('"action":"request"')),false,'URL alone is not consent to pair');
    await peer.fill('#roomIdInput',room);await peer.press('#roomIdInput','Enter');
    await host.locator('#pairReject').waitFor();
    const check=await peer.innerText('#pairCheck');
    assert.ok(/^\d{3} \d{3}$/.test(check));assert.ok(check===await host.innerText('#pairCheck'));
    assert.ok(await peer.isDisabled('#sendBtn'));assert.ok(await peer.isDisabled('#fileInput'));
    await host.click('#pairReject');await peer.locator('#pairRetry').waitFor();
    assert.ok(await peer.isDisabled('#sendBtn'));
    await peer.click('#pairRetry');await host.locator('#pairApprove').waitFor();
    assert.ok(await peer.innerText('#pairCheck')===await host.innerText('#pairCheck'));
    const pin=await host.evaluate(()=>window.encryption.exportKey());
    assert.ok(pin && pin.length>32);
    // A one-off network failure after approval must not strand the locked screen.
    let lostJoin = 0;
    await peer.route('**/api/join-room.php', route => { lostJoin++; return route.abort('failed'); }, {times:1});
    await host.click('#pairApprove');
    await peer.locator('#pairRetry').waitFor();
    assert.equal(lostJoin,1);
    assert.ok(await peer.isDisabled('#sendBtn'));
    await peer.click('#pairRetry');await host.locator('#pairApprove').waitFor();
    assert.ok(await peer.innerText('#pairCheck')===await host.innerText('#pairCheck'));
    await host.click('#pairApprove');await ready(peer);
    assert.ok(await peer.evaluate(r=>app.currentRoom===r && !location.hash,room));
    assert.ok(await link.isDisabled('#sendBtn'),'approval must be specific to the requesting device');
    const texts=['spoken-one-甲','spoken-two-乙','spoken-three-丙'];
    await send(host,peer,texts[0]);await send(peer,host,texts[1]);
    await peer.reload();await ready(peer);await send(host,peer,texts[2]);
    for (const marker of [pin,...texts]) assert.ok(!packets.some(p=>p.includes(marker)||p.includes(encodeURIComponent(marker))),'only protected data may cross the relay');
    assert.deepEqual(errors,[]);
    assert.ok(packets.some(body=>body.includes('"action":"approve"')));
    console.log('PASS spoken number, explicit approval, reject/retry, isolated address, three encrypted transfers and reload');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e.name,e.message.split('\n')[0],e.stack.split('\n').filter(s=>s.includes('pairing.cjs:')).slice(0,3));process.exitCode=1;});
