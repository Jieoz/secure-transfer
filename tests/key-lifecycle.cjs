'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
(async () => {
 const server = http.createServer((req,res) => { res.setHeader('Content-Type',req.url === '/crypto.js' ? 'application/javascript; charset=utf-8':'text/html; charset=utf-8'); res.end(req.url === '/crypto.js' ? fs.readFileSync(path.join(root,'crypto.js')) : '<!doctype html><script src="/crypto.js"></script>'); });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let browser; const passed=[];
 try {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || process.env.CHROMIUM_PATH;
  browser = await chromium.launch({headless:true,executablePath,args:['--no-sandbox']});
  const ctx=await browser.newContext(); const p=await ctx.newPage(); const base=`http://127.0.0.1:${server.address().port}`;
  await p.goto(base+'/?room=123456');
  const check=async(name,fn)=>{await fn();passed.push(name);console.log('PASS '+name)};
  await check('public generateRoomKey is random, cached synchronous export',async()=>{
   assert.equal(await p.evaluate(async()=>{const e=encryption; await e.generateRoomKey('123456');const a=await e.exportRoomKey();await e.generateRoomKey('123456');return a!==await e.exportRoomKey() && typeof e.exportKey()==='string';}),true);
  });
  const I='a'.repeat(32), J='b'.repeat(32), room='123456';
  const requests=[]; const logs=[]; ctx.on('request',r=>requests.push(r)); ctx.on('console',m=>logs.push(m.text()));
  await ctx.route('**/*', route=>new URL(route.request().url()).origin===base ? route.continue() : route.abort());
  const key=await p.evaluate(async()=>encryption.generateLocalKey());
  await check('activate, random local key and full fragment import',async()=>{
   assert.equal(Buffer.from(key,'base64').length,32);
   assert.notEqual(key,await p.evaluate(()=>encryption.generateLocalKey()));
   assert.deepEqual(await p.evaluate(async({room,I,key})=>encryption.activateRoom(room,I,{mode:'e2ee-v1',key}),{room,I,key}),{ready:true,remembered:false});
  });
  const full=await p.evaluate(()=>encryption.makeShareLink('full',{baseUrl:location.href+'&credential=discard#old'}));
  const q=await ctx.newPage(); await q.goto(base+'/?room='+room);
  await check('full parse and bidirectional IV-prefix message envelopes',async()=>{
   await q.evaluate(async({full})=>{const i=encryption.readInvitation(full); await encryption.activateRoom(i.roomId,i.instance,{mode:'e2ee-v1',key:i.key});},{full});
   for(const [a,b] of [[p,q],[q,p]]){ const msg=await a.evaluate(()=>encryption.encryptMessage('local synthetic hello'));assert.equal(msg.encrypted,true);assert.equal(msg.envelopeVersion,1);assert.equal(await b.evaluate(m=>encryption.decryptMessage(m),msg),'local synthetic hello'); }
   assert.deepEqual([...new URL(full).searchParams.keys()],['room']); assert.ok(new URL(full).hash.includes('key='));
   const addr=await p.evaluate(()=>encryption.makeShareLink('address'));assert.equal(new URL(addr).hash,'');
  });
  await check('password roundtrip, fresh salt/IV, wrong password remains locked, schema bounds',async()=>{
   const links=await p.evaluate(async()=>[await encryption.makeShareLink('password',{password:'test password'}),await encryption.makeShareLink('password',{password:'test password'})]);assert.notEqual(links[0],links[1]);
   await q.evaluate(()=>encryption.clearKey());
   assert.equal(await q.evaluate(async({link,room,I,key})=>{const i=encryption.readInvitation(link);let wrong=false;try{await encryption.unlockInvitation(i.token,'wrong password',{roomId:room,roomInstance:I})}catch(e){wrong=/[\u4e00-\u9fff]/.test(e.message);if(!wrong)throw Error('unexpected error:'+e.message)} if(!wrong||encryption.exportKey()!==null)throw Error('wrong-pass-not-locked:'+wrong);const result=await encryption.unlockInvitation(i.token,'test password',{roomId:room,roomInstance:I});return result===key;},{link:links[0],room,I,key}),true);
   assert.equal(await p.evaluate(async({link,room,J})=>{const i=encryption.readInvitation(link);for(const pass of ['short','x'.repeat(257)]){try{await encryption.makeShareLink('password',{password:pass});return false}catch{}}try{await encryption.unlockInvitation(i.token,'test password',{roomId:room,roomInstance:J});return false}catch{} const t=JSON.parse(atob(i.token.replace(/-/g,'+').replace(/_/g,'/')));t.iterations=999999999;try{encryption.readInvitation('#invite='+btoa(JSON.stringify(t)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,''));return false}catch{}return true;},{link:links[0],room,J}),true);
  });
  await check('session reload, independent context locked, instance isolation',async()=>{
   await p.reload();assert.equal((await p.evaluate(({room,I})=>encryption.activateRoom(room,I,{mode:'e2ee-v1'}),{room,I})).ready,true);
   const independent=await browser.newContext();try{const n=await independent.newPage();await n.goto(base);assert.equal((await n.evaluate(({room,I})=>encryption.activateRoom(room,I,{mode:'e2ee-v1'}),{room,I})).ready,false);}finally{await independent.close()}
   assert.equal((await p.evaluate(({room,J})=>encryption.activateRoom(room,J,{mode:'e2ee-v1'}),{room,J})).ready,false);
   assert.equal(await p.evaluate(async()=>{try{await encryption.encryptMessage('never plain');return false}catch{}try{await encryption.encryptFile(new File(['x'],'x'));return false}catch{}return true;}),true);
  });
  await check('remember new page, persistent storage state, forget exact scope',async()=>{
   await p.evaluate(async({room,I})=>{await encryption.activateRoom(room,I,{mode:'e2ee-v1'});await encryption.rememberKey(true);localStorage.setItem('unrelated','keep');},{room,I});
   const n=await ctx.newPage();await n.goto(base);assert.deepEqual(await n.evaluate(({room,I})=>encryption.activateRoom(room,I,{mode:'e2ee-v1'}),{room,I}),{ready:true,remembered:true});await n.close();
   const state=await ctx.storageState();const restored=await browser.newContext({storageState:state});try{const r=await restored.newPage();await r.goto(base);assert.equal((await r.evaluate(({room,I})=>encryption.activateRoom(room,I,{mode:'e2ee-v1'}),{room,I})).ready,true);}finally{await restored.close()}
   await p.evaluate(({room,J,key})=>encryption.activateRoom(room,J,{mode:'e2ee-v1',key}),{room,J,key});await p.evaluate(()=>encryption.rememberKey(true));await p.evaluate(({room,I})=>encryption.forgetRoom(room,I),{room,I});
   assert.ok(await p.evaluate(k=>encryption.exportKey()===k,key));assert.equal(await p.evaluate(()=>localStorage.getItem('unrelated')),'keep');
   assert.deepEqual(await p.evaluate(()=>encryption.rememberKey(false)),{ready:true,remembered:false});
   await p.reload();assert.deepEqual(await p.evaluate(({room,J})=>encryption.activateRoom(room,J,{mode:'e2ee-v1'}),{room,J}),{ready:true,remembered:false});
   await p.evaluate(()=>encryption.forgetRoom());await p.reload();assert.equal((await p.evaluate(({room,J})=>encryption.activateRoom(room,J,{mode:'e2ee-v1'}),{room,J})).ready,false);
  });
  await check('strict imports atomic state, initialize preserves imported room, storage errors visible',async()=>{
   assert.equal(await p.evaluate(async({room,I,key})=>{await encryption.activateRoom(room,I,{mode:'e2ee-v1',key});for(const raw of ['bad',btoa('x'.repeat(16)),key+' ']){try{await encryption.importRoomKey(raw,{roomId:'654321'});return false}catch{}}if(encryption.activeRoomId!==room||encryption.exportKey()!==key)return false;await encryption.initializeRoom(room);if(encryption.exportKey()!==key)return false;const original=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw Error('denied')};let failed=false;try{await encryption.rememberKey(true)}catch{failed=true}finally{Storage.prototype.setItem=original}return failed&&!encryption.remembered;},{room,I,key}),true);
  });
  await check('E2EE encryption failure never returns plaintext; legacy formats remain readable',async()=>{
   assert.equal(await p.evaluate(async({key})=>{const e=encryption;const original=crypto.subtle.encrypt;crypto.subtle.encrypt=async()=>{throw Error('injected')};let rejects=false;try{await e.encryptMessage('secret')}catch{rejects=true}finally{crypto.subtle.encrypt=original}if(!rejects)return false;await e.activateRoom('legacy1',null,{mode:'legacy'});await e.importRoomKey(key,{roomId:'legacy1'});const m=await e.encryptMessage('old text');if(m.envelopeVersion||m.iv||await e.decryptMessage(m)!=='old text')return false;const f=await e.encryptFile(new File(['old file'],'old.txt',{type:'text/plain'}));return f.encrypted && await (await e.decryptFile(f.data,'old.txt','text/plain')).text()==='old file';},{key}),true);
  });
  await check('independent v1.3 WebCrypto fixtures decode as text and whole files',async()=>{
   assert.ok(await p.evaluate(async key=>{
    const raw=Uint8Array.from(atob(key),c=>c.charCodeAt(0));
    const k=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const text='旧格式：legacy bytes';
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},k,new TextEncoder().encode(text));
    const wire=new Uint8Array([...iv,...new Uint8Array(cipher)]);
    const message={encrypted:true,data:btoa(String.fromCharCode(...wire))};
    const file=await encryption.decryptFile(wire.buffer,'legacy.txt','text/plain');
    return await encryption.decryptMessage(message)===text && await file.text()===text;
   },key));
  });
  await check('room switch during encryption cannot downgrade E2EE or rebind an invitation',async()=>{
   assert.ok(await p.evaluate(async({room,I,key})=>{
    const e=encryption;
    await e.activateRoom(room,I,{mode:'e2ee-v1',key});
    const pending=e.encryptFile({size:1,arrayBuffer:async()=>{await e.activateRoom('legacy1',null,{mode:'legacy'});throw Error('read failed')}});
    try { await pending; return false; } catch {}
    await e.activateRoom(room,I,{mode:'e2ee-v1',key});
    const invite=e.makeShareLink('password',{password:'test password'});
    await e.activateRoom('legacy1',null,{mode:'legacy'});
    await e.importRoomKey(await e.generateLocalKey(),{roomId:'legacy1'});
    try { const i=e.readInvitation(await invite);return await e.unlockInvitation(i.token,'test password',{roomId:room,roomInstance:I})===key; } catch { return true; }
   },{room,I,key}));
  });
  await check('credential helpers issue no requests or secret console output',async()=>{assert.ok(requests.every(r=>r.method()==='GET' && !r.postData() && ['document','script'].includes(r.resourceType()) && [base+'/',base+'/?room='+room,base+'/crypto.js'].includes(r.url())));assert.ok(logs.every(x=>!x.includes(key)&&!x.includes('test password')));});
  console.log('RESULT '+JSON.stringify({passed:passed.length,names:passed}));
 } finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});
