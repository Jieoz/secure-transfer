'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
 const server = http.createServer((req,res) => {
  if (req.url === '/') {res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><script src="/vendor/libsodium-0.9.0.js"></script><script src="/vendor/libsodium-wrappers-0.9.0.js"></script><script src="/stream-crypto.js"></script>');return;}
  const p=path.join(root,decodeURIComponent(req.url.split('?')[0]));
  if(!p.startsWith(root+path.sep)){res.writeHead(403).end();return;}
  fs.readFile(p,(e,b)=>{res.setHeader('Content-Type','text/javascript');if(e)res.writeHead(404).end();else res.end(b);});
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${server.address().port}`;
 let browser;
 try {
  browser=await chromium.launch({channel:'chromium',headless:true,args:['--no-sandbox']});
  const context=await browser.newContext();let external=0;
  await context.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();external++;return route.abort();});
  const page=await context.newPage();await page.goto(origin);await page.waitForLoadState('load');
  assert.equal(await page.evaluate(()=>typeof window.CipheroomStream),'object','browser must expose the durable stream API');
  const prepared=await page.evaluate(async()=>{
   const S=window.CipheroomStream, size=35*1024*1024;
   const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
   sessionStorage.testKey=JSON.stringify(Array.from(new Uint8Array(await crypto.subtle.exportKey('raw',key))));
   const f={size,name:'PRIVATE-real-name.bin',type:'application/private',slice(a,b){return new Blob([Uint8Array.from({length:b-a},(_,i)=>((a+i)*31+7)%251)]);}};
   const d=await S.encryptToStore(f,{roomKey:key},'reload35',{voice:true,duration:12});
   sessionStorage.testDesc=JSON.stringify(d);
   await sodium.ready;const h=sodium.crypto_generichash_init(null,32);
   for(let a=0;a<d.size;a+=65539)sodium.crypto_generichash_update(h,new Uint8Array(await (await S.readSlice(d,a,Math.min(a+65539,d.size))).arrayBuffer()));
   return {descriptor:d,hash:sodium.to_hex(sodium.crypto_generichash_final(h,32))};
  });
  assert.equal(prepared.descriptor.format,'cipheroom-secretstream-v1');
  assert(!JSON.stringify(prepared.descriptor).includes('PRIVATE-real-name'));
  await page.reload();
  const recovered=await page.evaluate(async()=>{
   const S=window.CipheroomStream,d=JSON.parse(sessionStorage.testDesc);
   const key=await crypto.subtle.importKey('raw',new Uint8Array(JSON.parse(sessionStorage.testKey)),{name:'AES-GCM'},false,['encrypt','decrypt']);
   await sodium.ready;const h=sodium.crypto_generichash_init(null,32);
   for(let a=0;a<d.size;a+=65539)sodium.crypto_generichash_update(h,new Uint8Array(await (await S.readSlice(d,a,Math.min(a+65539,d.size))).arrayBuffer()));
   const hash=sodium.to_hex(sodium.crypto_generichash_final(h,32));
   let pos=0,written=0,closed=false;
   const stream=new ReadableStream({async pull(c){if(pos===d.size){c.close();return;}const end=Math.min(pos+123457,d.size);c.enqueue(new Uint8Array(await (await S.readSlice(d,pos,end)).arrayBuffer()));pos=end;}});
   const result=await S.download(new Response(stream),d,{roomKey:key},{sink:{async write(bytes){for(let i=0;i<bytes.length;i++)if(bytes[i]!==((written+i)*31+7)%251)throw Error('plaintext mismatch');written+=bytes.length;},async close(){closed=true;},async abort(){}}});
   const metadata=await S.openMetadata(d,{roomKey:key});
   return {hash,written,closed,metadata,resultMetadata:result.metadata,saved:result.saved};
  });
  assert.equal(recovered.hash,prepared.hash);assert.equal(recovered.written,35*1024*1024);assert(recovered.closed&&recovered.saved);
  assert.equal(recovered.metadata.name,'PRIVATE-real-name.bin');assert.equal(recovered.metadata.voice,true);assert.equal(recovered.metadata.duration,12);
  assert(!('key' in recovered.metadata));assert(!('header' in recovered.metadata));assert.equal(external,0);
  console.log('PASS browser IDB 35MiB + real page reload + exact wire hash + incremental plaintext + metadata redaction; external requests=0');
  const cancelledPreparation=await page.evaluate(async()=>{
   const S=CipheroomStream,key=await crypto.subtle.importKey('raw',new Uint8Array(JSON.parse(sessionStorage.testKey)),{name:'AES-GCM'},false,['encrypt','decrypt']);
   const controller=new AbortController();let error;
   try{await S.encryptToStore(new File([new Uint8Array(3*1048576)],'cancel-private'),{roomKey:key},'cancel-test',{}, {signal:controller.signal,onProgress(){controller.abort();}});}catch(e){error=e.name;}
   const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('cipheroom-stream-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const counts=await new Promise((resolve,reject)=>{const tx=db.transaction(['preparations','chunks']);let marker,chunks;tx.objectStore('preparations').get('cancel-test').onsuccess=e=>marker=e.target.result;tx.objectStore('chunks').count(IDBKeyRange.bound(['cancel-test',0],['cancel-test',Number.MAX_SAFE_INTEGER])).onsuccess=e=>chunks=e.target.result;tx.oncomplete=()=>resolve({marker:!!marker,chunks});tx.onabort=()=>reject(tx.error);});db.close();
   return {error,...counts};
  });
  assert.deepEqual(cancelledPreparation,{error:'AbortError',marker:false,chunks:0});
  // Deterministic fault injection: Chromium's CDP quota override does not reliably
  // enforce IndexedDB writes on all builds. All rollback transactions remain real IDB.
  const quota=await page.evaluate(async()=>{
   const key=await crypto.subtle.importKey('raw',new Uint8Array(JSON.parse(sessionStorage.testKey)),{name:'AES-GCM'},false,['encrypt','decrypt']);let error,committed=0;
   const original=IDBObjectStore.prototype.add;
   IDBObjectStore.prototype.add=function(...args){if(this.name==='chunks'&&args[0].id==='quota-test'&&++committed===2)throw new DOMException('Injected storage quota exhaustion','QuotaExceededError');return original.apply(this,args);};
   const f={size:10*1048576,name:'quota-private',type:'x/test',slice(a,b){return new Blob([new Uint8Array(b-a)]);}};
   try{await CipheroomStream.encryptToStore(f,{roomKey:key},'quota-test');}catch(e){error=e.name;}finally{IDBObjectStore.prototype.add=original;}
   const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('cipheroom-stream-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const state=await new Promise((resolve,reject)=>{const tx=db.transaction(['preparations','chunks']);let marker,chunks;tx.objectStore('preparations').get('quota-test').onsuccess=e=>marker=e.target.result;tx.objectStore('chunks').count(IDBKeyRange.bound(['quota-test',0],['quota-test',Number.MAX_SAFE_INTEGER])).onsuccess=e=>chunks=e.target.result;tx.oncomplete=()=>resolve({marker:!!marker,chunks});tx.onabort=()=>reject(tx.error);});db.close();return {error,...state};
  });
  assert.deepEqual(quota,{error:'QuotaExceededError',marker:false,chunks:0});
  const disk=await page.evaluate(async()=>{
   const S=CipheroomStream,d=JSON.parse(sessionStorage.testDesc),key=await crypto.subtle.importKey('raw',new Uint8Array(JSON.parse(sessionStorage.testKey)),{name:'AES-GCM'},false,['encrypt','decrypt']);
   let pos=0;const incoming=new ReadableStream({async pull(c){if(pos===d.size){c.close();return;}const n=Math.min(d.size,pos+12*1048576),out=new Uint8Array(n-pos);for(let offset=pos;offset<n;){const end=Math.min(n,offset+4*1048576);out.set(new Uint8Array(await (await S.readSlice(d,offset,end)).arrayBuffer()),offset-pos);offset=end;}c.enqueue(out);pos=n;}});
   const result=await S.download(new Response(incoming),d,{roomKey:key});if(!result.file)throw Error('OPFS file expected');
   for(let a=0;a<result.file.size;a+=1048576){const bytes=new Uint8Array(await result.file.slice(a,a+1048576).arrayBuffer());for(let i=0;i<bytes.length;i++)if(bytes[i]!==((a+i)*31+7)%251)throw Error('OPFS bytes mismatch');}
   const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('cipheroom-stream-v1');let before=0;for await(const _ of dir.keys())before++;
   await result.cleanup();let after=0;for await(const _ of dir.keys())after++;
   return {size:result.file.size,before,after};
  });
  assert.equal(disk.size,35*1024*1024);assert.equal(disk.before,1);assert.equal(disk.after,0);
  console.log('PASS browser injected quota + cancel rollback + 35MiB OPFS disk download + >8MiB incoming chunk + output cleanup');
  const endings=await page.evaluate(async()=>{
   const S=CipheroomStream,d=JSON.parse(sessionStorage.testDesc),key=await crypto.subtle.importKey('raw',new Uint8Array(JSON.parse(sessionStorage.testKey)),{name:'AES-GCM'},false,['encrypt','decrypt']);
   const controller=new AbortController();let aborts=0,closes=0,error;
   const response=()=>{let pos=0;return new Response(new ReadableStream({async pull(c){if(pos===d.size){c.close();return;}const end=Math.min(pos+65539,d.size);c.enqueue(new Uint8Array(await (await S.readSlice(d,pos,end)).arrayBuffer()));pos=end;}}));};
   try{await S.download(response(),d,{roomKey:key},{signal:controller.signal,sink:{async write(){controller.abort();},async close(){closes++;},async abort(){aborts++;}}});}catch(e){error=e.name;}
   const getDirectory=navigator.storage.getDirectory;
   Object.defineProperty(navigator.storage,'getDirectory',{configurable:true,value:undefined});
   let largeError,smallResult;
   try{
    try{await S.download(response(),d,{roomKey:key});}catch(e){largeError=e.message;}
    const small=await S.encryptToStore(new File([new Uint8Array([1,2,3])],'tiny.bin'),{roomKey:key},'tiny');
    smallResult=await S.download(new Response(await S.readSlice(small,0,small.size)),small,{roomKey:key});
   }finally{Object.defineProperty(navigator.storage,'getDirectory',{configurable:true,value:getDirectory});}
   const bytes=Array.from(new Uint8Array(await smallResult.blob.arrayBuffer()));
   const root=await navigator.storage.getDirectory();await root.getFileHandle('unrelated-test',{create:true});
   const dir=await root.getDirectoryHandle('cipheroom-stream-v1',{create:true});await dir.getFileHandle('output-1-abcdef',{create:true});await dir.getFileHandle('unrelated-owned-dir-entry',{create:true});
   await S.cleanup({forget:true});
   let unavailable=false;try{await S.readSlice(d,0,1);}catch(e){unavailable=true;}
   const names=[];for await(const name of dir.keys())names.push(name);
   const outside=!!await root.getFileHandle('unrelated-test');
   const predicted=S.predictWireSize(524288000);let capError,readCalled=false;
   try{await S.encryptToStore({size:524288000,slice(){readCalled=true;}},{roomKey:key},'overcap');}catch(e){capError=e.message;}
   return {error,aborts,closes,largeError,bytes,names,outside,unavailable,predicted,capError,readCalled};
  });
  assert.equal(endings.error,'AbortError');assert.equal(endings.aborts,1);assert.equal(endings.closes,0);
  assert.match(endings.largeError,/32 MiB/);assert.deepEqual(endings.bytes,[1,2,3]);
  assert.deepEqual(endings.names,['unrelated-owned-dir-entry']);assert(endings.outside&&endings.unavailable);assert(endings.predicted>524288000);assert.match(endings.capError,/limit/);assert.equal(endings.readCalled,false);
  assert.equal(external,0);
  console.log('PASS download cancel + bounded no-OPFS fallback + forget scoped cleanup + preflight wire cap');
  await context.close();
 } finally {if(browser) await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
