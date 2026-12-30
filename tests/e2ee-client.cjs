'use strict';
// The release runner supplies a new, isolated real PHP server for this suite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const root = path.resolve(__dirname, '..');
function harness() {
  const nodes = new Map();
  const storage = () => {const rows = new Map(); return {getItem:k=>rows.get(k)||null,setItem:(k,v)=>rows.set(k,String(v)),removeItem:k=>rows.delete(k),key:i=>[...rows.keys()][i],get length(){return rows.size;}};};
  const node = id => ({id,value:'',textContent:'',innerHTML:'',hidden:false,disabled:false,style:{},dataset:{},classList:{add(){},remove(){},toggle(){}},setAttribute(){},removeAttribute(){},addEventListener(){},append(){},querySelector(){return null;},querySelectorAll(){return [];}});
  for(const id of ['encryptionBtn','encryptionIcon','encryptionText','messageInput','historyList','keyState','rememberKey','sendBtn','fileInput','uploadArea','voiceRecordBtn'])nodes.set(id,node(id));
  const document = {getElementById:id=>nodes.get(id)||null,querySelector:()=>null,querySelectorAll:()=>[],createElement:()=>node(''),addEventListener(){},body:node('body')};
  const context = {console,document,URL,URLSearchParams,Blob,FormData,AbortController,Event,crypto:webcrypto,localStorage:storage(),sessionStorage:storage(),navigator:{onLine:true},setTimeout,clearTimeout,setInterval,clearInterval,location:new URL('http://127.0.0.1:9999/?room=boundroom'),history:{replaceState(){}},fetch:async()=>{throw Error('unexpected network');}};
  context.window = {document,crypto:webcrypto,location:context.location,history:context.history,addEventListener(){},encryption:{isSupported:true,mode:'e2ee-v1',roomInstance:'a'.repeat(32),roomKey:{},keyBase64:'local-secret',remembered:false,clearKey(){this.roomKey=null;this.keyBase64=null;}}};
  context.window.encryption.activeRoomId='boundroom';
  vm.createContext(context); vm.runInContext(fs.readFileSync(path.join(root,'app.js'),'utf8')+'\nthis.App=SecureTransferApp;',context);
  const app = Object.create(context.App.prototype);
  Object.assign(app,{currentRoom:'boundroom',roomMode:'e2ee-v1',roomInstance:'a'.repeat(32),clientId:'clientA',transfers:[],apiBasePath:'/api/',currentEncryption:{enabled:true,mode:'e2ee-v1'}});
  app.showNotification=()=>{}; app.renderTransfers=()=>{};
  return {app,context,nodes,encryption:context.window.encryption};
}
test('E2EE public state without a key does not erase a locally bound key',async()=>{
  const h=harness();
  await h.app.syncEncryptionState({mode:'e2ee-v1',enabled:true,envelopeVersion:1});
  assert.equal(h.encryption.keyBase64,'local-secret');
  assert.ok(h.encryption.roomKey);
  assert.equal(h.app.currentEncryption.mode,'e2ee-v1');
});
test('startup probes an existing URL before explicit join, never implicit ping creation',async()=>{
  const h=harness(), events=[];
  h.encryption.initializeRoom=async()=>{events.push('implicit');return {roomId:'boundroom'};};
  h.encryption.readInvitation=()=>({roomId:'boundroom',kind:'address'});
  h.encryption.activateRoom=async()=>({ready:true,remembered:false});
  for(const name of ['initApiPathV2','initializeTheme','bindEvents','restoreTransfers','updateRoomInfo','updateRoomBadge','checkServerConfig','setupLifecycleHandlers','startPolling','startClientHeartbeat','refreshClientsPeriodically','loadClients','loadHistory','restorePendingMessage','clearHistoryDisplay','releaseMedia'])h.app[name]=async()=>{};
  h.app.initializeClientSession=async()=>events.push('implicit-ping');
  h.context.fetch=async url=>{events.push(url.includes('room-info')?'probe':'join');return {ok:true,json:async()=>({success:true,data:{exists:true,room:'boundroom',mode:'e2ee-v1',envelopeVersion:1,room_instance:'a'.repeat(32)}})};};
  await h.app.init();
  assert.equal(events[0],'probe');
  assert.ok(events.includes('join'));
  assert.ok(!events.some(e=>e.startsWith('implicit')));
});
test('locked E2EE rejects message and encryption downgrade before any network',async()=>{
  const h=harness();h.encryption.roomKey=null;
  let posts=0;h.context.fetch=async()=>{posts++;return {ok:true,json:async()=>({success:true,data:{}})};};
  h.encryption.encryptMessage=async()=>({encrypted:false,data:'plaintext'});
  h.app.messageStatus=()=>{};h.app.savePendingMessage=()=>{};h.app.showUnlockDialog=()=>{};
  h.nodes.get('messageInput').value='must remain local';
  await h.app.sendMessage();await h.app.toggleE2EE();
  assert.equal(posts,0);
  assert.equal(h.nodes.get('messageInput').value,'must remain local');
});
test('locked and exited workspaces cannot request a remote clear',async()=>{
  const h=harness();let confirmed=0;
  h.context.confirm=()=>{confirmed++;return false;};h.encryption.roomKey=null;
  await h.app.clearRoom();h.app.currentRoom=null;h.app.roomMode=null;await h.app.clearRoom();
  assert.equal(confirmed,0);
});
test('large E2EE files and voice use sealed descriptors and never upload raw metadata',async()=>{
  const h=harness(),size=35*1024*1024,raw={name:'secret-voice.webm',type:'audio/webm',size};
  const desc={id:'prep1',format:'cipheroom-secretstream-v1',size:size+595,manifest:'sealed'};
  let prepared=0,wire,extra;
  h.context.window.CipheroomStream={format:desc.format,maxWireBytes:524288000,predictWireSize:()=>desc.size,encryptToStore:async(file,crypto,id,meta)=>{prepared++;extra=meta;return desc;}};
  h.app.saveTransfer=async task=>{task.persisted=true;};h.app.loadHistory=async()=>{};
  h.app.transmitPayload=async task=>{wire=task;return {success:true,data:{}};};
  const task={id:'task1',name:raw.name,file:raw,room:h.app.currentRoom,roomInstance:h.app.roomInstance,state:'preparing',options:{isVoice:true,duration:5}};
  assert.throws(()=>h.app.checkTransfer({...task,roomInstance:'b'.repeat(32)}),/房间已切换/);
  await h.app.uploadFile(raw,{task,isVoice:true,duration:5});
  assert.equal(prepared,1);assert.equal(extra.voice,true);assert.equal(extra.duration,5);
  assert.equal(wire.payload,desc);assert.equal(wire.fields.originalName,'encrypted.bin');
  assert.equal(wire.fields.room_instance,task.roomInstance);
  assert.equal(wire.fields.originalType,'application/octet-stream');assert.equal(wire.fields.encrypted,'true');
  assert.equal(wire.fields.envelopeVersion,'1');assert.deepEqual(JSON.parse(wire.fields.fileEnvelope),desc);
  assert.equal(JSON.stringify(wire.fields).includes(raw.name),false);
});
test('copy action uses canonical full link rather than a room-only URL',async()=>{
  const h=harness();let copied;
  h.encryption.makeShareLink=async kind=>'test-fragment-'+kind;
  h.app.copyTextToClipboard=value=>{copied=value;};h.app.copyToClipboard=async value=>{copied=value;return true;};
  await h.app.copyRoomLink();assert.equal(copied,'test-fragment-full');
});
test('encrypted preview streams through the helper without a response.blob() read',async()=>{
  const h=harness();let buffered=false,streamed=false;
  const cipher={ok:true,body:{},blob:async()=>{buffered=true;return new Blob(['wire']);}};
  h.context.fetch=async()=>cipher;h.encryption.decryptFile=async()=>new Blob(['legacy']);
  h.context.window.CipheroomStream={download:async(response,desc)=>{assert.equal(response,cipher);assert.equal(desc.id,'id');streamed=true;return {blob:new Blob(['plain'])};}};
  const blob=await h.app.fetchFileBlob({fileEnvelope:{id:'id'},encrypted:true,filename:'abc'},'boundroom');
  assert.equal(buffered,false);assert.equal(streamed,true);assert.equal(await blob.text(),'plain');
});
test('failed create keeps the exact journal and never activates without a matching response',async()=>{
  const h=harness(),bodies=[];let activated=0,generated=0;
  h.app.guardRoomChange=()=>true;h.app.finishRoomEntry=async()=>{};h.app.releaseMedia=()=>{};
  h.encryption.generateLocalKey=async()=>{generated++;return 'local-only';};
  h.encryption.activateRoom=async()=>{activated++;};
  h.app.requestJSON=async(url,opts)=>{
    assert.match(url,/create-room\.php$/);const body=JSON.parse(opts.body);bodies.push(body);
    const journal=JSON.parse(h.context.sessionStorage.getItem('cipheroom-pending-create-v1'));
    assert.equal(journal.request_id,body.request_id);assert.equal(journal.key,'local-only');
    assert.equal(opts.body.includes('local-only'),false);
    if(bodies.length===1)throw Error('response lost');
    return {room:body.room,mode:'e2ee-v1',envelopeVersion:1,room_instance:'b'.repeat(32)};
  };
  await h.app.createNewRoom('newroom');assert.equal(activated,0);assert.equal(generated,1);
  await h.app.createNewRoom('newroom');assert.equal(activated,1);assert.equal(generated,1);
  assert.deepEqual(bodies[0],bodies[1]);assert.equal(h.context.sessionStorage.length,0);
});

test('presence cannot downgrade encryption or retain a key for a replacement instance',async()=>{
  for(const change of [{mode:'legacy'},{room_instance:'b'.repeat(32)}]){
    const h=harness();h.app.clearHistoryDisplay=()=>{};h.app.setSyncStatus=()=>{};
    h.context.fetch=async()=>({ok:true,json:async()=>({success:true,data:{mode:'e2ee-v1',room_instance:h.app.roomInstance,envelopeVersion:1,encryption:{mode:'e2ee-v1',enabled:true,envelopeVersion:1},...change}})});
    await h.app.registerClientPresence();
    assert.equal(h.encryption.roomKey,null);assert.equal(h.nodes.get('sendBtn').disabled,true);
    assert.equal(h.app.roomMode,'e2ee-v1');assert.equal(h.app.keyState,'locked');
  }
});
test('forget waits for abort and cleans only current scoped preparation and local output',async()=>{
  const h=harness(),events=[];h.context.confirm=()=>true;
  for(const name of ['messageStatus','clearHistoryDisplay','closeModal','renderClients','hideNewMsgToast','setSyncStatus'])h.app[name]=()=>{};
  h.app.saveTransfer=async t=>events.push('delete:'+t.id);
  h.encryption.forgetRoom=async()=>{events.push('key');h.encryption.clearKey();};
  h.context.window.CipheroomStream={remove:async id=>events.push('remove:'+id)};
  const controller=new AbortController();
  const download={room:h.app.currentRoom,controller,done:new Promise(resolve=>controller.signal.addEventListener('abort',()=>setTimeout(()=>{events.push('aborted');resolve();},5)))};
  h.app._downloads=new Set([download]);h.app._streamOutputs=new Set([{room:h.app.currentRoom,purpose:'save',cleanup:async()=>events.push('output')}]);
  h.app.transfers=['boundroom','otherroom'].map(room=>({id:room,room,payload:{id:room,format:'cipheroom-secretstream-v1'}}));
  await h.app.forgetCurrentRoom();assert.equal(events[0],'aborted');assert.equal(events.at(-1),'key');assert.ok(events.includes('output'));
  assert.ok(events.includes('remove:boundroom'));assert.ok(!events.some(e=>e.includes('otherroom')));assert.equal(h.app.transfers.length,1);assert.equal(h.app.currentRoom,null);
});

// Standalone tests may run without the PHP fixture. Never contact a configured live site.
const origin=process.env.CIPHEROOM_TEST_URL;
if (process.env.CIPHEROOM_BROWSER_QA && !origin) throw Error('Run the PHP journey via scripts/test-all.py');
if(origin) test('real explicit rooms, invites, opaque upload, refresh/resume and two peers',{timeout:135000},async t=>{
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
  const errors=[],requests=[],markers=['synthetic-password-0473','sealed-client-name.txt','sealed-refresh-name.dat','sealed-body-456','sealed-A-124','sealed-B-219'];
  const seen=[], unbound=[];
  let instance;
  async function peer(width) {
    const ctx=await browser.newContext({viewport:{width,height:840},acceptDownloads:true});
    await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await ctx.newPage();page.setDefaultTimeout(14000);
    page.on('pageerror',e=>errors.push(e.name));
    page.on('request',req=>{
      const url=new URL(req.url());if(url.origin!==origin)return;
      const body=req.postDataBuffer();
      if(instance && req.method()==='POST' && /\/(join-room|client-ping|send-message|clear-room|upload|resumable-upload)\.php$/.test(url.pathname)) {
        const init = !url.pathname.endsWith('/resumable-upload.php') || body?.includes('name="action"\r\n\r\ninit\r\n');
        if(init && !body?.includes(instance))unbound.push(url.pathname);
      }
      const probe=Buffer.concat([Buffer.from(url.pathname+url.search),body || Buffer.alloc(0)]);
      if(markers.some(marker=>probe.includes(marker) || probe.includes(encodeURIComponent(marker))))seen.push(url.pathname);
      requests.push(url.pathname);
    });return page;
  }
  async function ready(page,locked=false){
    await page.waitForFunction(lock=>typeof app!=='undefined' && app?.currentRoom && app.pollInterval && !app._roomEntryBusy && app.roomMode==='e2ee-v1' && !!window.encryption.roomKey!==lock,locked);
    assert.equal(await page.isDisabled('#sendBtn'),locked);
    assert.equal(await page.isDisabled('#fileInput'),locked);
    assert.equal(await page.evaluate(()=>location.hash.length),0);
  }
  async function receive(page,text){const item=page.getByText(text,{exact:true});await item.waitFor();assert.equal(await item.count(),1);}
  async function save(page,name,expected){
    const row=page.locator('.history-item.file').filter({hasText:name});await row.waitFor({timeout:25000});
    assert.equal(await row.count(),1);const event=page.waitForEvent('download',{timeout:35000});
    await row.locator('.download-btn').click();const download=await event;
    assert.equal(download.suggestedFilename(),name);
    assert.ok(fs.readFileSync(await download.path()).equals(expected),'download must match the original bytes');
  }
  async function send(page,other,text){
    const reply=page.waitForResponse(r=>r.url().endsWith('/send-message.php'));
    await page.fill('#messageInput',text);await page.click('#sendBtn');const response=await reply;
    assert.equal(response.status(),200,'real E2EE message POST');assert.equal((await response.json()).success,true);
    await receive(other,text);await receive(page,text);
  }
  try {
    const a=await peer(1280),b=await peer(360);
    await a.goto(origin);await ready(a);
    instance=await a.evaluate(()=>app.roomInstance);assert.match(instance,/^[0-9a-f]{32}$/);
    assert.match(await a.innerText('#copyRoomBtn'),/含密钥/);
    assert.match(await a.innerText('#emptyGuide'),/先.*邀请/);
    assert.equal(requests.filter(p=>p.endsWith('/create-room.php')).length,1);
    await a.click('#shareRoomBtn');await a.waitForSelector('#roomQr svg');
    const full=await a.inputValue('#shareRoomLink');assert.ok(new URL(full).hash.startsWith('#key='));
    markers.push(new URLSearchParams(new URL(full).hash.slice(1)).get('key'));
    await a.selectOption('#shareKind','address');await a.waitForFunction(()=>document.querySelector('#shareRoomLink').value && !document.querySelector('#shareRoomLink').value.includes('#'));
    const address=await a.inputValue('#shareRoomLink');assert.equal(new URL(address).hash,'');
    await a.selectOption('#shareKind','password');await a.fill('#sharePassword',markers[0]);await a.click('#generateInvite');
    await a.waitForFunction(()=>document.querySelector('#shareRoomLink').value.includes('#invite='));
    const invitation=await a.inputValue('#shareRoomLink');markers.push(new URL(invitation).hash.slice(8));await a.click('#modalClose');
    await b.goto(address);await ready(b,true);
    await a.fill('#messageInput','locked-then-readable');await a.click('#sendBtn');
    await b.getByText('已锁定 · 加密消息',{exact:true}).waitFor();
    assert.equal(await b.getByText('locked-then-readable',{exact:true}).count(),0);
    const different=await b.evaluate(async link=>{
      const url=new URL(link),parts=new URLSearchParams(url.hash.slice(1));
      parts.set('key',await window.encryption.generateLocalKey());url.hash=parts.toString();return url.href;
    },full);
    await b.fill('#roomIdInput',different);await b.click('#joinRoomBtn');
    await b.waitForFunction(()=>!app._roomEntryBusy && !document.querySelector('#roomIdInput').value.includes('#'));
    assert.equal(await b.isDisabled('#sendBtn'),true,'an unrelated credential cannot open existing authenticated history');
    await b.fill('#roomIdInput',full);await b.click('#joinRoomBtn');await ready(b);
    await receive(b,'locked-then-readable');
    await b.reload();await ready(b);
    await b.click('#roomToolsBtn');await b.check('#rememberKey');await b.waitForFunction(()=>window.encryption.remembered);await b.click('#closeToolsBtn');
    b.once('dialog',dialog=>dialog.accept());await b.click('#moreMenuBtn');await b.click('#forgetRoomBtn');
    await b.waitForFunction(()=>!app.currentRoom && !app._forgetting && !app.pollInterval && !window.encryption.roomKey);
    assert.equal(await b.evaluate(()=>Object.keys(localStorage).concat(Object.keys(sessionStorage)).some(k=>k.startsWith('cipheroom:key:v1:'))),false);
    await b.goto(invitation);await ready(b,true);await b.fill('#unlockPassword','wrong-credential');await b.click('#unlockSubmit');
    await b.waitForFunction(()=>document.querySelector('#unlockError').textContent.length>0);assert.equal(await b.isDisabled('#sendBtn'),true);
    await b.fill('#unlockPassword',markers[0]);await b.click('#unlockSubmit');await ready(b);
    await b.waitForSelector('#modal',{state:'hidden'});
    await receive(b,'locked-then-readable');
    t.diagnostic('real PHP: create, three share modes, locked address, pasted link, session refresh, remember/forget, wrong/right password');
    const small=Buffer.from(markers[3]);await a.setInputFiles('#fileInput',{name:markers[1],mimeType:'text/plain',buffer:small});
    await save(b,markers[1],small);
    assert.ok(await a.evaluate(async()=>{
      const file=new File([new Uint8Array(4096)],'synthetic-voice.webm',{type:'audio/webm'});
      return (await app.uploadFile(file,{isVoice:true,duration:5})).success;
    }));
    await b.locator('.history-item.voice .voice-content').waitFor();
    assert.ok(await b.locator('.history-item.voice .file-bubble-size').evaluate(el=>el.textContent.includes('05')));
    // IndexedDB may open successfully but reject even a tiny write. Keep the same
    // encrypted task and receipt through a reload, or stop before the first POST.
    const tabFile={name:'tab-only-name.txt',mimeType:'text/plain',buffer:Buffer.from('tab-only-body-578')};
    markers.push(tabFile.name,tabFile.buffer.toString());
    const tab=await peer(360);await tab.goto(full);await ready(tab);
    const uploads=()=>requests.filter(p=>p.endsWith('/upload.php')||p.endsWith('/resumable-upload.php')).length;
    const previous=uploads();
    await tab.evaluate(()=>{
      const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
      for(const [method,original] of [['add',add],['put',put]])IDBObjectStore.prototype[method]=function(...args){
        if(this.transaction.db.name==='cipheroom-stream-v1'){window.denied=true;throw new DOMException('','QuotaExceededError');}
        return original.apply(this,args);
      };
      const save=app.saveTransfer.bind(app);app.saveTransfer=async(t,rm)=>{
        const result=await save(t,rm);
        if(!rm && t.persisted && !window.halted){window.halted=true;await app.transferAction(t.id,'pause');}
        return result;
      };
    });
    await tab.setInputFiles('#fileInput',tabFile);
    await tab.waitForFunction(()=>!app.queueRunning&&app.transfers.length===1);
    assert.deepEqual(await tab.evaluate(()=>[window.denied,app.transfers[0].state,!!app.transfers[0].persisted]),[true,'paused',true]);
    assert.match(await tab.innerText('#transferQueue'),/本标签页/);assert.equal(uploads(),previous);
    const checkpoint=()=>tab.evaluate(()=>{const k=Object.keys(sessionStorage).filter(x=>x.startsWith('cipheroom:transfer:v1:'));return k.map(x=>sessionStorage[x]);});
    const journal=await checkpoint();assert.equal(journal.length,1);assert.ok(!markers.some(m=>journal[0].includes(m)));
    const entry=JSON.parse(journal[0]);assert.ok(entry.requestId&&entry.sessionCipher&&entry.fields.fileEnvelope);
    await tab.reload();await ready(tab);await tab.waitForSelector('#transferQueue [data-action="resume"]');
    // Simulate a stalled *task* database, independently of the preparation store.
    const stallTasks=()=>{
      if(location.protocol==='about:')return;
      const mode=sessionStorage.getItem('fixture:stall');
      const open=IDBFactory.prototype.open,read=IDBObjectStore.prototype.getAll;
      if(mode==='open')IDBFactory.prototype.open=function(name,...args){
        if(name!=='cipheroom-transfer-v1'||window.held)return open.call(this,name,...args);
        const req={result:{close(){window.lateClosed=true;}}};window.held=()=>req.onsuccess();return req;
      };
      if(mode==='read')IDBObjectStore.prototype.getAll=function(...args){
        if(this.transaction.db.name!=='cipheroom-transfer-v1'||window.held)return read.apply(this,args);
        const key=Object.keys(sessionStorage).find(k=>k.startsWith('cipheroom:transfer:v1:'));
        const req={result:[JSON.parse(sessionStorage.getItem(key))]};window.held=()=>req.onsuccess();return req;
      };
    };
    await tab.addInitScript(stallTasks);
    const stalledReload=async mode=>{
      await tab.evaluate(m=>sessionStorage.setItem('fixture:stall',m),mode);
      await tab.reload();await ready(tab);await tab.waitForFunction(()=>!!window.held);
      const visible=await tab.locator('#transferQueue [data-action="resume"]').isVisible();
      assert.equal(visible,true,`tab task must be actionable before stalled ${mode} completes`);
      assert.equal(uploads(),previous);assert.deepEqual(await checkpoint(),journal);
    };
    await stalledReload('open');
    await tab.waitForFunction(()=>app._transferReadFailed===true,null,{timeout:5500});
    assert.ok(await tab.evaluate(async()=>{window.held();return window.lateClosed&&(await app.transferDatabase()).name==='cipheroom-transfer-v1';}));
    await stalledReload('read');
    // Forget while the read is pending, then deliver a stale completion.
    tab.once('dialog',d=>d.accept());await tab.click('#moreMenuBtn');await tab.click('#forgetRoomBtn');
    await tab.waitForFunction(()=>!app.currentRoom&&!app._forgetting,null,{timeout:5500});
    await tab.evaluate(()=>window.held());
    assert.deepEqual(await checkpoint(),[]);assert.equal(await tab.evaluate(()=>app.transfers.length),0);
    assert.equal(uploads(),previous);
    // Restore the original fixture, not a new request, to exercise a real send under a blocked read.
    await tab.evaluate(row=>sessionStorage.setItem('cipheroom:transfer:v1:'+row.id,JSON.stringify(row)),entry);
    await tab.goto('about:blank');await tab.goto(full);await ready(tab);await tab.waitForFunction(()=>!!window.held);
    await tab.waitForSelector('#transferQueue [data-action="resume"]',{timeout:1800});
    assert.ok(JSON.stringify(await checkpoint())===JSON.stringify(journal));
    assert.ok(await tab.evaluate(r=>app.transfers[0].requestId===r.requestId && app.transfers[0].sessionCipher===r.sessionCipher,entry));
    await tab.click('#transferQueue [data-action="resume"]');await save(a,tabFile.name,tabFile.buffer);
    await tab.waitForFunction(()=>!app.queueRunning&&app.transfers[0].state==='uploaded');
    assert.equal(uploads(),previous+1);assert.deepEqual(await checkpoint(),[]);
    await tab.evaluate(()=>window.held());
    assert.equal(await tab.evaluate(()=>app.transfers.length),1);
    t.diagnostic('stalled task open/read: early resume, bounded completion, late close, scoped forget and exact receiver bytes');
    await tab.evaluate(()=>{
      const put=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){if(k.startsWith('cipheroom:transfer:v1:')){window.deniedTab=true;throw new DOMException('','QuotaExceededError');}return put.call(this,k,v);};
      IDBObjectStore.prototype.add=IDBObjectStore.prototype.put=function(){throw new DOMException('','QuotaExceededError');};
    });
    await tab.setInputFiles('#fileInput',tabFile);
    await tab.waitForFunction(()=>!app.queueRunning&&app.transfers.length===2);
    assert.deepEqual(await tab.evaluate(()=>[window.deniedTab,app.transfers.at(-1).state]),[true,'failed']);
    assert.match(await tab.innerText('#transferQueue'),/存储/);assert.equal(uploads(),previous+1);
    await tab.setInputFiles('#fileInput',{...tabFile,buffer:Buffer.alloc(1048577)});
    await tab.waitForFunction(()=>!app.queueRunning&&app.transfers.length===3);
    assert.equal(await tab.evaluate(()=>app.transfers.at(-1).state),'failed');
    assert.match(await tab.locator('.transfer-state').last().innerText(),/存储/);assert.equal(uploads(),previous+1);
    await tab.context().close();
    t.diagnostic('real PHP: denied IndexedDB, sealed tab-only resume, no uploads on dual denial or oversized fallback');
    const big=Buffer.alloc(35*1024*1024,0x6b);big[big.length-1]=0x39;
    // Interrupt only after the real server accepted one chunk and its cursor is in IndexedDB.
    await a.evaluate(()=>{
      const original=app.saveTransfer.bind(app);let paused=false;
      app.saveTransfer=async(task,remove)=>{
        await original(task,remove);
        if(!paused && !remove && task.uploadId && task.offset>0 && task.offset<task.payload.size){paused=true;await app.transferAction(task.id,'pause');}
      };
    });
    await a.setInputFiles('#fileInput',{name:markers[2],mimeType:'application/octet-stream',buffer:big});
    await a.waitForFunction(()=>app.transfers.some(t=>t.state==='paused'&&t.uploadId&&t.persisted)&&!app.queueRunning,null,{timeout:35000});
    const snapshot=async()=>a.evaluate(async()=>{
      const db=await app.transferDatabase();const rows=await new Promise((resolve,reject)=>{const req=db.transaction('tasks').objectStore('tasks').getAll();req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      const task=rows.find(row=>row.uploadId);return {id:task.id,upload:task.uploadId,request:task.requestId,offset:task.offset,descriptor:JSON.stringify(task.payload),name:task.name,hasBlob:task.payload instanceof Blob,raw:JSON.stringify(task)};
    });
    const before=await snapshot();assert.equal(before.hasBlob,false);assert.equal(before.name,'encrypted.bin');assert.ok(before.request && before.upload && before.offset>0);
    assert.ok(!markers.some(s=>before.raw.includes(s)),'persisted task must be opaque');
    await a.reload();await ready(a);await a.waitForSelector('#transferQueue [data-action="resume"]');
    const after=await snapshot();assert.ok(JSON.stringify(before)===JSON.stringify(after),'prepared bytes, request, upload and cursor retained');
    await a.click('#transferQueue [data-action="resume"]');await save(b,markers[2],big);
    await a.waitForFunction(()=>!app.queueRunning && app.transfers.some(t=>t.state==='uploaded'));
    assert.equal(await a.evaluate(async()=>{const db=await app.transferDatabase();return await new Promise(resolve=>{const req=db.transaction('tasks').objectStore('tasks').count();req.onsuccess=()=>resolve(req.result);});}),0);
    t.diagnostic('real PHP: sealed small download and 35 MiB prepared ciphertext refresh/resume byte exact');
    await send(a,b,markers[4]);await send(b,a,markers[5]);
    const testRoot=process.env.CIPHEROOM_TEST_ROOT;
    assert.ok(testRoot && path.isAbsolute(testRoot));
    const id=await a.evaluate(()=>app.currentRoom);assert.match(id,/^[a-zA-Z0-9-]+$/);
    const stored=fs.readFileSync(path.join(testRoot,'rooms',id+'.json'),'utf8');
    assert.ok(!markers.some(s=>stored.includes(s)),'credentials, plaintext or metadata reached room JSON');
    assert.equal(JSON.parse(stored).room_instance,instance);
    a.once('dialog',d=>d.accept());await a.click('#moreMenuBtn');await a.click('#clearRoomBtn');
    await b.waitForFunction(()=>!document.querySelector('.history-item'));
    assert.deepEqual(unbound,[],'room writes should bind the exact instance');
    await b.fill('#roomIdInput','missingabc');await b.click('#joinRoomBtn');await b.waitForSelector('#confirmCreateRoom');await b.click('#modalClose');
    assert.deepEqual(seen,[],'credentials, plaintext and raw metadata must stay local');assert.deepEqual(errors,[]);
    for(const page of [a,b])assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('#historyList').clientHeight>80 && document.querySelector('#sendBtn').getBoundingClientRect().bottom<=innerHeight),true);
    assert.equal(requests.filter(p=>p.endsWith('/create-room.php')).length,1);
  } finally {await browser.close();}
});
