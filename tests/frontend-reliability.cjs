'use strict';
// Network seams exercise the real app methods, not a PHP/API end-to-end test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
function harness({storage = new Map(), fetch = async () => { throw Error('offline'); }} = {}) {
  const nodes = new Map(), listeners = {}, timers = new Map(); let seq = 0, now = 100000, encryptions = 0;
  function node(id) { return {id, value:'', textContent:'', style:{}, dataset:{}, children:[], listeners:{}, classList:{add(){},remove(){}}, setAttribute(){}, append(...children){this.children.push(...children);}, addEventListener(type, fn){(this.listeners[type] ||= []).push(fn);}, dispatchEvent(e){for(const fn of this.listeners[e.type] || []) fn(e);}, focus(){}}; }
  for (const id of ['messageInput','messageSendStatus','syncStatus']) nodes.set(id,node(id));
  const document = {hidden:false, getElementById:id=>nodes.get(id)||null, createElement:()=>node(''), querySelector:()=>null, querySelectorAll:()=>[], body:node('body'), addEventListener(type,fn){(listeners[type] ||= []).push(fn);}};
  const localStorage = {getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i],get length(){return storage.size;}};
  const clock = class extends Date {static now(){return now;}};
  const context = {document,localStorage,navigator:{onLine:true},console:{log(){},warn(){},error(){}},URL,URLSearchParams,Blob,FormData,AbortController,Event,crypto:webcrypto,Date:clock, setTimeout:(fn,delay)=>{const id=++seq;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++seq,clearInterval:id=>timers.delete(id),fetch:(...args)=>fetch(...args),confirm:()=>true};
  context.window={crypto:webcrypto, encryption:{encryptMessage:async text=>{encryptions++;return {opaque:'prepared-'+encryptions, text};},decryptMessage:async p=>p.text},addEventListener:(type,fn)=>{(listeners[type] ||= []).push(fn);},matchMedia:()=>({addEventListener(){},addListener(){}})};
  vm.createContext(context); vm.runInContext(source+'\nthis.App=SecureTransferApp;',context);
  const app=Object.create(context.App.prototype); Object.assign(app,{currentRoom:'roomA',clientId:'clientA',apiBasePath:'/api/',lastMessageId:0,transfers:[]});
  const bubbles=[];app.addLocalMessage=(...args)=>bubbles.push(args);app.showNotification=()=>{};app.ensureNewMsgToast=()=>{};app.initializeVoiceControls=()=>{};app.loadHistory=async()=>0;
  return {app,context,nodes,storage,timers,listeners,bubbles,document,input:nodes.get('messageInput'),get encryptions(){return encryptions;},set now(v){now=v;},get now(){return now;},async tick(){const [id,t]=timers.entries().next().value||[];if(!t)return;timers.delete(id);await t.fn();},event(type){for(const fn of listeners[type]||[])fn();}};
}
const reply = (data,status=200) => ({ok:status>=200&&status<300,status,json:async()=>data});
const status = state => reply({success:true,data:{state,result:state==='missing'?null:{id:17}}});

test('lost POST response confirms committed once without a second send', async()=>{
  const requests=[]; const h=harness({fetch:async(url,options)=>{requests.push({url,options});if(url.includes('send-message'))throw Error('response lost');return status('committed');}});
  h.input.value='原稿'; await h.app.sendMessage();
  assert.equal(h.input.value,''); assert.equal(h.bubbles.length,0);
  assert.ok(h.app._ownMessageIds.has(17));assert.equal(h.app.messageUncertain,null);assert.match(h.nodes.get('messageSendStatus').textContent,/已发送/);
  assert.equal(requests.filter(r=>r.options?.method==='POST').length,1);
  const body=JSON.parse(requests[0].options.body);assert.match(body.request_id,/^[A-Za-z0-9_-]{16,128}$/);assert.equal(body.client_id,'clientA');
  assert.equal(h.encryptions,1);assert.equal(h.storage.size,0);
});
test('missing receipt retries the identical prepared payload and key',async()=>{
  const posts=[];const h=harness({fetch:async(url,options)=>{if(url.includes('request-status'))return status('missing');posts.push(options.body);if(posts.length===1)throw Error('lost');return reply({success:true,data:{id:18}});}});
  h.input.value='重复安全';await h.app.sendMessage();await h.app.sendMessage();
  assert.equal(posts.length,2);assert.equal(posts[0],posts[1]);assert.equal(h.encryptions,1);assert.equal(h.bubbles.length,0);assert.ok(h.app._ownMessageIds.has(18));assert.equal(h.app.messageUncertain,null);assert.equal(h.storage.size,0);assert.match(h.nodes.get('messageSendStatus').textContent,/已发送/);
});
test('status failure never changes key, re-POSTs or clears an edited draft',async()=>{
  const posts=[];const h=harness({fetch:async(url,options)=>{if(options?.method==='POST')posts.push(options.body);throw Error('offline');}});
  h.input.value='原稿';await h.app.sendMessage();const key=h.app.messageUncertain.requestId;
  h.input.value='后来编辑';await h.app.sendMessage();assert.equal(posts.length,1);assert.equal(h.input.value,'后来编辑');assert.equal(h.app.messageUncertain.requestId,key);
});
test('refresh reconciles before posting and restores only its own pending draft',async()=>{
  const storage=new Map();const first=harness({storage});first.input.value='刷新原稿';await first.app.sendMessage();
  const requests=[];const next=harness({storage,fetch:async(url,options)=>{requests.push({url,options});return status('committed');}});
  await next.app.restorePendingMessage();await next.app.sendMessage();
  assert.equal(requests.filter(r=>r.options?.method==='POST').length,0);assert.equal(next.input.value,'');assert.equal(next.encryptions,0);
});
test('a committed response cannot erase a later edit or append into another room',async()=>{
  let release,started;const ready=new Promise(resolve=>{started=resolve;});const h=harness({fetch:()=>new Promise(resolve=>{release=resolve;started();})});h.input.value='旧';const pending=h.app.sendMessage();await ready;
  h.input.value='新';h.app.currentRoom='roomB';h.app.clientId='clientB';release(reply({success:true,data:{id:18}}));await pending;
  assert.equal(h.input.value,'新');assert.equal(h.bubbles.length,0);assert.equal(h.storage.size,0);
});
test('removed receipts do not recreate a bubble or clear the draft',async()=>{
  const h=harness({fetch:async(url)=>{if(url.includes('send-message'))throw Error('lost');return status('removed');}});h.input.value='已清空';await h.app.sendMessage();
  assert.equal(h.bubbles.length,0);assert.equal(h.input.value,'已清空');assert.match(h.nodes.get('messageSendStatus').textContent,/撤回或清空/);
});
test('expired pending drops stored opaque body and never auto-replays',async()=>{
  let posts=0;const h=harness({fetch:async(url,options)=>{if(options?.method==='POST')posts++;throw Error('lost');}});h.input.value='保留';await h.app.sendMessage();h.now+=3600001;await h.app.sendMessage();
  assert.equal(posts,1);assert.equal(h.input.value,'保留');assert.equal(JSON.parse([...h.storage.values()][0]).payload,undefined);
});
test('polling does not depend on a browser named historyList global',async()=>{
  const h=harness();let calls=0;h.app.loadHistory=async()=>{calls++;return 0;};h.app.startPolling();await h.tick();assert.equal(calls,1);h.app.stopPolling();assert.equal(h.timers.size,0);
});
test('hidden/offline polling pauses and resume uses one immediate scheduler',async()=>{
  const h=harness();h.app.startClientHeartbeat=()=>{};h.app.refreshClientsPeriodically=()=>{};h.app.stopClientsTickerTimer=()=>{};h.app.setupLifecycleHandlers();h.app.startPolling();
  h.document.hidden=true;h.event('visibilitychange');assert.equal(h.timers.size,0);
  h.document.hidden=false;h.event('visibilitychange');assert.equal(h.timers.size,1);assert.equal([...h.timers.values()][0].delay,0);
  h.event('online');assert.equal(h.timers.size,1);h.app.stopPolling();
});
test('small/voice retry confirms receipt without a second XHR upload',async()=>{
  const h=harness({fetch:async()=>status('committed')});let sends=0;
  h.context.XMLHttpRequest=class {constructor(){this.upload={};}open(){}send(){sends++;this.onerror();}};
  h.app.renderTransfers=()=>{};h.app.saveTransfer=async()=>{};
  const task={id:'small',room:'roomA',clientId:'clientA',state:'uploading',payload:new Blob(['voice']),fields:{isVoice:'true'},name:'voice.webm'};
  const result=await h.app.transmitPayload(task);assert.equal(result.data.id,17);assert.equal(sends,1);assert.match(task.requestId,/^[A-Za-z0-9_-]{16,128}$/);
});
test('typing revision prevents clearing a draft edited away and back',async()=>{
  let release,started;const ready=new Promise(r=>started=r);const h=harness({fetch:()=>new Promise(r=>{release=r;started();})});
  h.app.bindEvents();h.input.value='原稿';const pending=h.app.sendMessage();await ready;
  h.input.value='改';h.input.dispatchEvent(new Event('input'));h.input.value='原稿';h.input.dispatchEvent(new Event('input'));release(reply({success:true,data:{id:23}}));await pending;assert.equal(h.input.value,'原稿');
});
test('storage failure retains prepared payload and draft and prevents POST',async()=>{
  let posts=0;const h=harness({fetch:async()=>{posts++;return reply({success:true,data:{id:1}});}});h.context.localStorage.setItem=()=>{throw Error('quota');};h.input.value='不能丢';await h.app.sendMessage();await h.app.sendMessage();assert.equal(posts,0);assert.equal(h.encryptions,1);assert.equal(h.input.value,'不能丢');assert.match(h.nodes.get('messageSendStatus').textContent,/尚未提交/);
});
test('bounded sync backoff recovers from repeated HTTP failure',async()=>{
  const h=harness();h.app.loadHistory=async()=>{h.app._historyFailed=true;return 0;};h.app.startPolling();const delays=[];
  for(let i=0;i<8;i++){await h.tick();delays.push([...h.timers.values()][0].delay);}assert.deepEqual(delays,[2000,4000,8000,12000,12000,12000,12000,12000]);
  h.app.loadHistory=async()=>{h.app._historyFailed=false;return 1;};await h.tick();assert.equal([...h.timers.values()][0].delay,2000);assert.equal(h.nodes.get('syncStatus').textContent,'已同步');h.app.stopPolling();
});
test('active/idle and after-send fast window have bounded frequency',async()=>{
  const h=harness();h.app.startPolling();for(let i=0;i<12;i++)await h.tick();assert.equal([...h.timers.values()][0].delay,12000);
  h.app.requestSync(true);await h.tick();assert.equal([...h.timers.values()][0].delay,1000);h.now+=11000;await h.tick();assert.equal([...h.timers.values()][0].delay,2000);h.now+=30000;await h.tick();assert.equal([...h.timers.values()][0].delay,12000);h.app.stopPolling();
});
test('IME confirmation never sends while ordinary Enter has one owner',()=>{
  const h=harness();let sends=0;h.app.sendMessage=()=>sends++;h.app.bindEvents();
  const key=(extra={})=>({type:'keydown',key:'Enter',timeStamp:100,isTrusted:false,preventDefault(){},...extra});
  h.input.dispatchEvent({type:'compositionstart'});h.input.dispatchEvent(key());h.input.dispatchEvent({type:'compositionend',timeStamp:100});h.input.dispatchEvent(key({isComposing:true}));h.input.dispatchEvent(key({keyCode:229}));h.input.dispatchEvent(key({shiftKey:true}));assert.equal(sends,0);h.input.dispatchEvent(key({timeStamp:101}));h.input.dispatchEvent(key({ctrlKey:true,timeStamp:102}));assert.equal(sends,2);
});
test('expired legacy upload drops persisted payload on restore',async()=>{
  const h=harness();h.app.ensureTransferUI=()=>{};h.app.renderTransfers=()=>{};let saved=0;h.app.saveTransfer=async()=>saved++;
  const row={id:'old',room:'roomA',clientId:'clientA',requestId:'x'.repeat(32),firstSubmittedAt:h.now-3600001,payload:new Blob(['expired'])};
  h.app.transferDatabase=async()=>({transaction:()=>({objectStore:()=>({getAll:()=>{const r={};queueMicrotask(()=>{r.result=[row];r.onsuccess();});return r;}})})});
  await h.app.restoreTransfers();assert.equal(h.app.transfers[0].payload,null);assert.equal(h.app.transfers[0].state,'expired');assert.ok(saved>0);
});
test('actual history HTTP 429/503 responses are not reported as synced',async()=>{
  for(const code of [429,503]){const h=harness({fetch:async()=>reply({success:false,error:'busy'},code)});h.app.loadHistory=h.context.App.prototype.loadHistory.bind(h.app);await h.app.loadHistory();assert.equal(h.app._historyFailed,true);assert.match(h.nodes.get('syncStatus').textContent,/不可用/);}
});
test('scheduler cannot overlap a pending history request or resurrect after stop',async()=>{
  const h=harness();let release,started,calls=0;const ready=new Promise(r=>started=r);h.app.loadHistory=()=>new Promise(r=>{calls++;release=r;started();});h.app.startPolling();const tick=h.tick();await ready;h.app.requestSync();await h.tick();assert.equal(calls,1);h.app.stopPolling();release(0);await tick;assert.equal(h.timers.size,0);
});
test('browser preserves named-global independence, bubbles, IP, IME and state layout', {skip:!process.env.CIPHEROOM_BROWSER_QA},async()=>{
  const http=require('node:http'),os=require('node:os');
  const {chromium}=require('playwright');const {AxeBuilder}=require('@axe-core/playwright');
  const root=path.join(__dirname,'..');const html=fs.readFileSync(path.join(root,'index.html'),'utf8');const css=fs.readFileSync(path.join(root,'ui.css'),'utf8');const ui=fs.readFileSync(path.join(root,'workspace-ui.js'),'utf8');
  const screenshots=process.env.CIPHEROOM_QA_SCREENSHOTS||fs.mkdtempSync(path.join(os.tmpdir(),'cipheroom-ui-'));fs.mkdirSync(screenshots,{recursive:true});
  const seam=`\nSecureTransferApp.prototype.init=async function(){this.currentRoom='roomA';this.clientId='clientA';this.apiBasePath='/api/';this.bindEvents();this.setupLifecycleHandlers();this.syncEncryptionState=async()=>{};};\n`;
  let sends=0;const server=http.createServer((req,res)=>{const name=new URL(req.url,'http://local').pathname.split('/').pop();let body,type='text/javascript';if(name==='index.html'||name===''){body=html;type='text/html';}else if(name==='ui.css'){body=css;type='text/css';}else if(name==='app.js')body=source+seam;else if(name==='workspace-ui.js')body=ui;else if(name==='crypto.js')body=`window.encryption={encryptMessage:async text=>({text}),decryptMessage:async payload=>payload.text};`;else if(name==='qrcode.js')body='';else if(name==='send-message.php'){sends++;req.resume();req.on('end',()=>{res.writeHead(503);res.end('response unavailable');});return;}else if(name==='get-history.php'){body=JSON.stringify({success:true,data:{history:sends?[{id:71,type:'message',content:{text:'中文测试'},timestamp:1}]:[],room_info:{clear_id:'test-clear'}}});type='application/json';}else if(name==='request-status.php'){body=JSON.stringify({success:true,data:{state:'committed',result:{id:71}}});type='application/json';}else if(name==='room-info.php'){body=JSON.stringify({success:true,data:{cleanup_mode:'lazy',retention_seconds:3600,last_activity:1,expires_at:3601,now:2}});type='application/json';}else {res.writeHead(404);res.end();return;}res.setHeader('Content-Type',type);res.end(body);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
  try{browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']});const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    const named=await page.evaluate(async()=>{const list=document.getElementById('historyList');list.id='historyList-renamed';delete window.historyList;const a=Object.create(SecureTransferApp.prototype);a.currentRoom='roomA';let calls=0,complete;const done=new Promise(resolve=>complete=resolve);a.loadHistory=async()=>{calls++;complete();return 0;};try{a.startPolling();a.requestSync();await Promise.race([done,new Promise((_,reject)=>setTimeout(()=>reject(Error('poll did not run without named global')),3000))]);return {calls,hasNamed:typeof window.historyList!=='undefined'};}finally{a.stopPolling();list.id='historyList';}});assert.equal(named.hasNamed,false);assert.equal(named.calls,1);
    await page.locator('#messageInput').fill('中文测试');await page.locator('#messageInput').dispatchEvent('compositionstart');await page.locator('#messageInput').press('Enter');assert.equal(sends,0);await page.locator('#messageInput').dispatchEvent('compositionend');await page.locator('#messageInput').press('Enter');await page.waitForFunction(()=>document.querySelector('#messageInput').value==='');assert.equal(sends,1);await page.waitForSelector('.history-item.own');assert.equal(await page.locator('.history-item.own').count(),1);
    await page.evaluate(async()=>{app.lastMessageId=71;await app.displayHistory([{id:72,type:'message',content:{text:'另一台设备'},timestamp:1}]);app.renderClients([{id:'clientB',ip:'2001:db8::1234',ua:'A'.repeat(300),joined_at:1,last_seen:2}]);app.messageStatus('正在确认结果；网络暂不可用，草稿保留。',true);app.setSyncStatus('同步暂不可用，稍后重试');app.stopPolling();});
    assert.match(await page.locator('.client-ip').innerText(),/2001:db8/);
    for(const width of [320,768,1440]){await page.setViewportSize({width,height:900});await page.waitForTimeout(80);const geometry=await page.evaluate(()=>{const own=document.querySelector('.own'),other=document.querySelector('.other'),send=document.querySelector('#sendBtn');const a=own.getBoundingClientRect(),b=other.getBoundingClientRect(),s=send.getBoundingClientRect();return {overflow:document.documentElement.scrollWidth>innerWidth,aligned:a.right>b.right,own:getComputedStyle(own.querySelector('.message-bubble')).backgroundColor,other:getComputedStyle(other.querySelector('.message-bubble')).backgroundColor,send:s.bottom<=innerHeight && s.left>=0,aria:document.querySelector('#syncStatus').getAttribute('aria-live')};});assert.equal(geometry.overflow,false);assert.equal(geometry.aligned,true);assert.notEqual(geometry.own,geometry.other);assert.equal(geometry.send,true);assert.equal(geometry.aria,'polite');const axe=await new AxeBuilder({page}).analyze();assert.deepEqual(axe.violations.map(v=>v.id),[]);await page.screenshot({path:path.join(screenshots,`frontend-${width}.png`)});}
    assert.deepEqual(errors,[]);
  } finally {if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));if(!process.env.CIPHEROOM_QA_SCREENSHOTS)fs.rmSync(screenshots,{recursive:true,force:true});}
});
test('a status lookup crossing the one-hour deadline cannot replay missing',async()=>{
  let h;let posts=0;h=harness({fetch:async(url)=>{if(url.includes('send-message')){posts++;throw Error('lost');}h.now+=1800001;return status('missing');}});h.input.value='超时';await h.app.sendMessage();await h.app.sendMessage();assert.equal(posts,1);assert.equal(h.input.value,'超时');
});
test('invalid committed status without a result never consumes draft',async()=>{
  const h=harness({fetch:async(url)=>{if(url.includes('send-message'))throw Error('lost');return reply({success:true,data:{state:'committed',result:null}});}});h.input.value='仍需确认';await h.app.sendMessage();assert.equal(h.input.value,'仍需确认');assert.ok(h.app.messageUncertain);
});
test('two tabs sharing identity cannot overwrite each others pending payload',async()=>{
  const storage=new Map();const first=harness({storage});first.input.value='first';await first.app.sendMessage();const original=[...storage.values()][0];let posts=0;
  const second=harness({storage,fetch:async()=>{posts++;throw Error('offline');}});second.input.value='second';await second.app.sendMessage();assert.equal(posts,0);assert.equal([...storage.values()][0],original);assert.equal(second.input.value,'second');
});
// Tiny DOM seam; history loading, display, receipts and message rendering stay real.
function historyDOM(h) {
  const list={children:[],appendChild(n){this.children.push(n);},set innerHTML(value){this.children=[];},get innerHTML(){return '';}};
  h.nodes.set('historyList',list);
  const create=h.document.createElement;
  h.document.createElement=()=>{const node=create();node.setAttribute=(name,value)=>{if(name==='data-id')node.dataset.id=String(value);};return node;};
  h.document.querySelector=selector=>{const match=/^\[data-id="([^"]+)"\]$/.exec(selector);return match?list.children.find(node=>node.dataset.id===match[1])||null:null;};
  delete h.app.addLocalMessage;
  h.app.formatTime=()=>'';h.app.linkifyText=text=>text;h.app.copyMessageButton=()=>{};h.app.scrollToBottom=()=>{};
  h.app.hideNewMsgToast=()=>{};h.app.releaseMedia=()=>{};h.app.updateBatchDownload=()=>{};
  h.app.syncEncryptionState=async()=>{};h.app.updateStats=()=>{};
  h.app.loadHistory=h.context.App.prototype.loadHistory.bind(h.app);
  return list;
}
for(const operation of ['lookup','initial POST']) {
  test(`delayed ${operation} receipt cannot resurrect a message after observed clear`,async()=>{
    let release,started,posts=0;const ready=new Promise(resolve=>started=resolve);
    const h=harness({fetch:async(url,options)=>{
      if(url.includes('get-history'))return reply({success:true,data:{history:[{id:20,type:'message',content:{text:'清空后的新消息'},timestamp:2}],room_info:{clear_id:'new-clear'}}});
      if(options?.method==='POST')posts++;
      started();return new Promise(resolve=>release=resolve);
    }});
    const list=historyDOM(h);let syncs=0;h.app.requestSync=()=>syncs++;
    h.app.lastClearId='old-clear';h.app.lastMessageId=17;h.input.value='旧消息';
    let flight;
    if(operation==='lookup') {
      const record={room:'roomA',clientId:'clientA',requestId:'a'.repeat(32),payload:{text:'旧消息'},firstSubmittedAt:h.now,draft:'旧消息',draftVersion:0,submitted:true};
      h.app.savePendingMessage(record);h.app.messageUncertain=record;
      flight=h.app.confirmPendingMessage(record,false);
    } else flight=h.app.sendMessage();
    await ready;h.input.value='用户后来编辑的草稿';
    await h.app.loadHistory(true);
    assert.equal(h.app.lastClearId,'new-clear');assert.equal(h.app.lastMessageId,20);
    assert.deepEqual(list.children.map(node=>node.dataset.id),['20']);
    release(operation==='lookup'?status('committed'):reply({success:true,data:{id:17}}));await flight;
    assert.deepEqual(list.children.map(node=>node.dataset.id),['20'],'receipt must not reinsert an obsolete message');
    await h.app.loadHistory(true);
    assert.deepEqual(list.children.map(node=>node.dataset.id),['20'],'later history must remain authoritative');
    assert.equal(h.input.value,'用户后来编辑的草稿');assert.equal(h.app.messageUncertain,null);
    assert.equal(h.storage.size,0);assert.ok(h.app._ownMessageIds.has(17));assert.equal(syncs,1);
    assert.match(h.nodes.get('messageSendStatus').textContent,/已发送/);assert.equal(posts,operation==='lookup'?0:1);
  });
}
test('confirmed send is eventually displayed exactly once by authoritative history',async()=>{
  let posts=0;const h=harness({fetch:async(url,options)=>{
    if(options?.method==='POST'){posts++;return reply({success:true,data:{id:17}});}
    return reply({success:true,data:{history:[{id:17,type:'message',content:{text:'唯一消息'},timestamp:1}],room_info:{clear_id:'current-clear'}}});
  }});
  const list=historyDOM(h);let syncs=0;h.app.requestSync=()=>syncs++;h.input.value='唯一消息';await h.app.sendMessage();
  assert.equal(h.input.value,'');assert.equal(h.app.messageUncertain,null);assert.equal(h.storage.size,0);
  assert.equal(list.children.length,0,'receipts confirm sending without locally inventing display records');
  assert.equal(syncs,1);assert.equal(posts,1);assert.ok(h.app._ownMessageIds.has(17));
  await h.app.loadHistory(true);await h.app.loadHistory(true);
  assert.deepEqual(list.children.map(node=>node.dataset.id),['17']);assert.match(list.children[0].className,/\bown\b/);
  assert.match(list.children[0].innerHTML,/唯一消息/);assert.equal(posts,1);
});
module.exports={harness,reply,status};
