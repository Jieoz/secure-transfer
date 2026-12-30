/* Cipheroom v1 file adapter. Uses official libsodium 0.9.0 secretstream API.
 * Load local vendor/libsodium-0.9.0.js, vendor/libsodium-wrappers-0.9.0.js first.
 * Native state handles never leave this module. No plaintext fallback on failure. */
(function (global) {
 'use strict';
 const FORMAT='cipheroom-secretstream-v1', CHUNK=1048576, OVERHEAD=17;
 const MAX_WIRE=524288000, BUFFER_LIMIT=33554432, READ_LIMIT=8388608;
 const DB_NAME='cipheroom-stream-v1', OPFS_DIR='cipheroom-stream-v1';
 const AGE=86400000, enc=new TextEncoder(), dec=new TextDecoder();
 let database;
 const activePreparations=new Set(), activeOutputs=new Set();
 const sodium=()=>global.sodium;
 async function ready(){if(!sodium()||!sodium().ready)throw Error('Local encryption library is unavailable');await sodium().ready;}
 function cancelled(signal){if(signal&&signal.aborted)throw new DOMException('Operation cancelled','AbortError');}
 function wireSize(size){if(!Number.isSafeInteger(size)||size<0)throw Error('Invalid file size');return size+Math.max(1,Math.ceil(size/CHUNK))*OVERHEAD;}
 function checkId(id){if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw Error('Invalid preparation id');}
 const b64=x=>sodium().to_base64(x,sodium().base64_variants.ORIGINAL);
 function unb64(x){if(typeof x!=='string')throw Error('Invalid encrypted manifest');return sodium().from_base64(x,sodium().base64_variants.ORIGINAL);}
 function validate(d){
  if(!d||d.format!==FORMAT)throw Error('Unsupported encrypted file format');checkId(d.id);
  if(d.chunkBytes!==CHUNK||!Number.isSafeInteger(d.count)||d.count<1||!Number.isSafeInteger(d.size)||d.size<17||d.size>MAX_WIRE||d.count!==Math.max(1,Math.ceil((d.size-d.count*17)/CHUNK)))throw Error('Invalid encrypted file descriptor');
  if(typeof d.iv!=='string'||typeof d.manifest!=='string'||d.manifest.length>16000||enc.encode(JSON.stringify(d)).length>16384)throw Error('Invalid encrypted file envelope');
  if(unb64(d.iv).length!==12)throw Error('Invalid manifest IV');
 }
 const aad=d=>enc.encode(JSON.stringify([d.format,d.id,d.size,d.chunkBytes,d.count]));
 const STORAGE_WAIT=2500;
 // Timing out a browser API does not cancel it. Only the caller may start the
 // next operation; late handles go directly to the owning cleanup function.
 function bounded(p,onLate){
  return new Promise((resolve,reject)=>{
   let expired=false;
   const timer=setTimeout(()=>{expired=true;reject(new DOMException('Browser storage timed out','TimeoutError'));},STORAGE_WAIT);
   p.then(value=>{
    clearTimeout(timer);
    if(!expired)resolve(value);
    else if(onLate)Promise.resolve().then(()=>onLate(value)).catch(()=>{});
   },e=>{clearTimeout(timer);reject(e);});
  });
 }
 function openDB(){
  if(database)return database;
  const pending=new Promise((resolve,reject)=>{
   if(!global.indexedDB)throw new DOMException('IndexedDB unavailable','NotSupportedError');
   const r=global.indexedDB.open(DB_NAME,1);
   r.onupgradeneeded=()=>{const db=r.result;db.createObjectStore('preparations',{keyPath:'id'});db.createObjectStore('chunks',{keyPath:['id','index']});};
   r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new DOMException('Encrypted file storage is blocked by another tab','InvalidStateError'));
   r.onsuccess=()=>{const db=r.result;if(database!==pending){db.close();return;}db.onversionchange=()=>{db.close();if(database===pending)database=null;};resolve(db);};
  });
  database=pending;pending.catch(()=>{if(database===pending)database=null;});return pending;
 }
 async function transaction(names,mode,work,{backgroundRollback=false}={}){
  const db=await bounded(openDB());let tx,requestError;
  const pending=new Promise((resolve,reject)=>{
   tx=db.transaction(names,mode);let result;
   tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(requestError||tx.error||Error('Encrypted file transaction aborted'));
   tx.onerror=e=>{requestError=e.target.error||tx.error;};
   try{result=work(tx,v=>{result=v;});}catch(e){requestError=e;tx.abort();}
  });
  try{return await bounded(pending);}catch(e){
   if(e.name==='TimeoutError'&&tx&&!backgroundRollback)try{tx.abort();}catch{} // already committing
   // A delayed abort event must not turn a known duplicate into a timeout.
   throw requestError||e;
  }
 }
 async function reserve(id){
  const token=crypto.randomUUID();let submitted=false;
  try{
   await transaction(['preparations'],'readwrite',tx=>{
    tx.objectStore('preparations').add({id,status:'preparing',updated:Date.now(),token});submitted=true;
   });
  }catch(e){
   // A commit may beat abort while its notification is still queued. Queue a
   // conditional delete behind it, never deleting an older or retried task.
   if(submitted&&e.name==='TimeoutError')transaction(['preparations'],'readwrite',tx=>{
    const store=tx.objectStore('preparations');
    store.get(id).onsuccess=event=>{if(event.target.result?.token===token)store.delete(id);};
   },{backgroundRollback:true}).catch(()=>{});
   throw e;
  }
 }
 async function getPreparation(id){return transaction(['preparations'],'readonly',(tx,set)=>{tx.objectStore('preparations').get(id).onsuccess=e=>set(e.target.result);});}
 async function getChunk(id,index){return transaction(['chunks'],'readonly',(tx,set)=>{tx.objectStore('chunks').get([id,index]).onsuccess=e=>{const r=e.target.result;set(r&&new Uint8Array(r.bytes));};});}
 async function erase(id){
  checkId(id);await transaction(['preparations','chunks'],'readwrite',tx=>{
   tx.objectStore('preparations').delete(id);
   tx.objectStore('chunks').delete(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]));
  });
 }
 async function remove(id){checkId(id);if(activePreparations.has(id))throw Error('Cancel and await preparation before removing it');return erase(id);}
 async function encryptToStore(file,roomCrypto,id,extraMetadata={},options={}){
  await ready();checkId(id);cancelled(options.signal);
  if(!roomCrypto||!roomCrypto.roomKey)throw Error('Unlock the room before encrypting');
  const size=wireSize(file.size);if(size>MAX_WIRE)throw Error('Encrypted file exceeds the 524288000-byte upload limit');
  if(!extraMetadata||typeof extraMetadata!=='object'||Array.isArray(extraMetadata))throw Error('Invalid file metadata');
  const extra=JSON.parse(JSON.stringify(extraMetadata));if(enc.encode(JSON.stringify(extra)).length>4096)throw Error('File metadata too large');
  const count=Math.max(1,Math.ceil(file.size/CHUNK));
  const descriptor={format:FORMAT,id,size,chunkBytes:CHUNK,count};
  let begun=false,complete=false,state,key,sessionCipher;if(activePreparations.has(id))throw Error('Preparation is already active');activePreparations.add(id);
  try{
   try{
    await reserve(id);begun=true;
   }catch(e){
    cancelled(options.signal);
    if(file.size>CHUNK||typeof options.onSessionCipher!=='function'||
       !['QuotaExceededError','TimeoutError','SecurityError','InvalidStateError','NotSupportedError','NotAllowedError','UnknownError'].includes(e.name))throw e;
   }
   key=sodium().crypto_secretstream_xchacha20poly1305_keygen();
   const init=sodium().crypto_secretstream_xchacha20poly1305_init_push(key);state=init.state;
   for(let index=0;index<count;index++){
    cancelled(options.signal);
    const plain=new Uint8Array(await file.slice(index*CHUNK,Math.min(file.size,(index+1)*CHUNK)).arrayBuffer());
    if(plain.length!==Math.min(CHUNK,Math.max(0,file.size-index*CHUNK)))throw Error('File changed while preparing');
    let cipher;
    try{cipher=sodium().crypto_secretstream_xchacha20poly1305_push(state,plain,null,index===count-1?sodium().crypto_secretstream_xchacha20poly1305_TAG_FINAL:sodium().crypto_secretstream_xchacha20poly1305_TAG_MESSAGE);}
    finally{sodium().memzero(plain);}
    cancelled(options.signal);
    if(begun)await transaction(['chunks'],'readwrite',tx=>{tx.objectStore('chunks').add({id,index,bytes:cipher});});
    else sessionCipher=cipher;
    if(options.onProgress)options.onProgress({phase:'preparing',loaded:Math.min(file.size,(index+1)*CHUNK),total:file.size});
   }
   const manifest={key:b64(key),header:b64(init.header),plainBytes:file.size,name:String(file.name||'file'),type:String(file.type||'application/octet-stream'),extra};
   const bytes=enc.encode(JSON.stringify(manifest));if(bytes.length>10000)throw Error('File metadata too large');
   const iv=crypto.getRandomValues(new Uint8Array(12));
   try{descriptor.iv=b64(iv);descriptor.manifest=b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(descriptor)},roomCrypto.roomKey,bytes)));}
   finally{sodium().memzero(bytes);}
   validate(descriptor);cancelled(options.signal);
   if(!begun){options.onSessionCipher(b64(sessionCipher));return descriptor;}
   await transaction(['preparations'],'readwrite',tx=>{tx.objectStore('preparations').put({id,status:'ready',updated:Date.now(),descriptor});});
   cancelled(options.signal);complete=true;return descriptor;
  }finally{
   if(state!==undefined)sodium().free(state);if(key)sodium().memzero(key);
   try{if(begun&&!complete)await erase(id);}finally{activePreparations.delete(id);}
  }
 }
 async function readSlice(descriptor,start,end){
  await ready();validate(descriptor);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>descriptor.size||end-start>READ_LIMIT)throw Error('Invalid ciphertext slice (maximum 8 MiB)');
  const saved=await getPreparation(descriptor.id);
  if(!saved||saved.status!=='ready'||JSON.stringify(saved.descriptor)!==JSON.stringify(descriptor))throw Error('Prepared ciphertext is unavailable or descriptor changed');
  const out=new Uint8Array(end-start),stride=CHUNK+OVERHEAD;
  for(let pos=start;pos<end;){const index=Math.floor(pos/stride),chunk=await getChunk(descriptor.id,index);
   if(!chunk)throw Error('Prepared ciphertext record is missing');
   const offset=pos-index*stride,n=Math.min(end-pos,chunk.length-offset);if(n<=0)throw Error('Invalid stored ciphertext');
   out.set(chunk.subarray(offset,offset+n),pos-start);pos+=n;
  }return new Blob([out],{type:'application/octet-stream'});
 }
 async function openManifest(descriptor,roomCrypto){
  await ready();validate(descriptor);if(!roomCrypto||!roomCrypto.roomKey)throw Error('Unlock the room before downloading');
  const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(descriptor.iv),additionalData:aad(descriptor)},roomCrypto.roomKey,unb64(descriptor.manifest)));
  let m;try{m=JSON.parse(dec.decode(bytes));}finally{sodium().memzero(bytes);}
  if(!m||!Number.isSafeInteger(m.plainBytes)||m.plainBytes<0||wireSize(m.plainBytes)!==descriptor.size||Math.max(1,Math.ceil(m.plainBytes/CHUNK))!==descriptor.count||typeof m.name!=='string'||typeof m.type!=='string'||!m.extra||typeof m.extra!=='object'||Array.isArray(m.extra)||unb64(m.key).length!==32||unb64(m.header).length!==24)throw Error('Invalid encrypted file manifest');
  return m;
 }
 const metadata=m=>Object.assign({},m.extra,{name:m.name,type:m.type,plainBytes:m.plainBytes});
 async function openMetadata(descriptor,roomCrypto){const m=await openManifest(descriptor,roomCrypto);try{return metadata(m);}finally{delete m.key;delete m.header;}}
 async function opfsDirectory(create){if(!navigator.storage||!navigator.storage.getDirectory)return null;const root=await bounded(navigator.storage.getDirectory());try{return await bounded(root.getDirectoryHandle(OPFS_DIR,{create}));}catch(e){if(!create&&e.name==='NotFoundError')return null;throw e;}}
 async function chooseSink(m,options){
  if(options.sink)return {sink:options.sink,result:()=>({saved:true})};
  if(options.fileHandle){const sink=await options.fileHandle.createWritable();return {sink,result:()=>({saved:true})};}
  try{
   const directory=await opfsDirectory(true);
   if(directory){
    const name=`output-${Date.now()}-${crypto.randomUUID()}`;
    const cleanup=async()=>{activeOutputs.delete(name);await bounded(directory.removeEntry(name)).catch(e=>{if(e.name!=='NotFoundError')throw e;});};
    const handle=await bounded(directory.getFileHandle(name,{create:true}),cleanup);let writable;
    activeOutputs.add(name);
    try{writable=await bounded(handle.createWritable(),async late=>{try{await late.abort();}finally{await cleanup();}});}
    catch(e){cleanup().catch(()=>{});throw e;}
    return {sink:{write:p=>writable.write(p),close:()=>writable.close(),async abort(e){try{await writable.abort(e);}finally{await cleanup();}}},async result(){activeOutputs.delete(name);return {file:await handle.getFile(),cleanup};}};
   }
  }catch(e){
   if(m.plainBytes>BUFFER_LIMIT)throw Error('Temporary disk storage is unavailable; select a save location for this file',{cause:e});
  }
  if(m.plainBytes>BUFFER_LIMIT)throw Error('This browser cannot save this large decrypted file. Use a browser with disk saving; the in-memory limit is 32 MiB.');
  const parts=[];let size=0;
  return {sink:{async write(p){size+=p.length;if(size>BUFFER_LIMIT)throw Error('32 MiB memory download limit exceeded');parts.push(p);},async close(){},async abort(){parts.length=0;}},result(){const blob=new Blob(parts,{type:m.type});parts.length=0;return {blob};}};
 }
 async function download(response,descriptor,roomCrypto,options={}){
  cancelled(options.signal);const m=await openManifest(descriptor,roomCrypto);let selected,state,reader,key;
  try{
   if(!response||!response.body||(response.ok===false))throw Error('Encrypted download response unavailable');
   selected=await chooseSink(m,options);cancelled(options.signal);
   key=unb64(m.key);state=sodium().crypto_secretstream_xchacha20poly1305_init_pull(unb64(m.header),key);sodium().memzero(key);key=null;delete m.key;delete m.header;
   reader=response.body.getReader();let pending=new Uint8Array(),cursor=0,total=0;
   const onAbort=()=>{reader.cancel(options.signal.reason).catch(()=>{});};
   if(options.signal)options.signal.addEventListener('abort',onAbort,{once:true});
   try{
    async function exact(n){const out=new Uint8Array(n);let written=0;
     while(written<n){cancelled(options.signal);if(cursor===pending.length){const next=await reader.read();cancelled(options.signal);if(next.done)throw Error('Encrypted file is incomplete');pending=next.value;cursor=0;if(!(pending instanceof Uint8Array))throw Error('Invalid network data');}
      const amount=Math.min(n-written,pending.length-cursor);out.set(pending.subarray(cursor,cursor+amount),written);written+=amount;cursor+=amount;
     }return out;
    }
    for(let i=0;i<descriptor.count;i++){
     const n=i===descriptor.count-1?descriptor.size-(descriptor.count-1)*(CHUNK+17):CHUNK+17;
     const plain=sodium().crypto_secretstream_xchacha20poly1305_pull(state,await exact(n),null);
     const expected=i===descriptor.count-1?sodium().crypto_secretstream_xchacha20poly1305_TAG_FINAL:sodium().crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
     if(!plain||plain.tag!==expected)throw Error('Encrypted file record could not be verified');
     cancelled(options.signal);await selected.sink.write(plain.message);total+=plain.message.length;
     if(options.onProgress)options.onProgress({phase:'decrypting',loaded:total,total:m.plainBytes});
    }
    if(cursor!==pending.length)throw Error('Encrypted file has unexpected trailing data');
    for(;;){cancelled(options.signal);const next=await reader.read();cancelled(options.signal);if(next.done)break;if(next.value.length)throw Error('Encrypted file has unexpected trailing data');}
    if(total!==m.plainBytes)throw Error('Decrypted file size mismatch');cancelled(options.signal);
    await selected.sink.close();return Object.assign({metadata:metadata(m)},await selected.result());
   }finally{if(options.signal)options.signal.removeEventListener('abort',onAbort);}
  }catch(error){if(reader)await reader.cancel(error).catch(()=>{});if(selected)await Promise.resolve(selected.sink.abort(error)).catch(()=>{});throw error;}
  finally{if(state!==undefined)sodium().free(state);if(key)sodium().memzero(key);delete m.key;delete m.header;if(reader)reader.releaseLock();}
 }
 async function cleanup(options={}){
  // Call after cancelling/awaiting transfers on explicit forget. Only this app's stores/directory.
  const cutoff=Date.now()-AGE;
  const records=await transaction(['preparations'],'readonly',(tx,set)=>{tx.objectStore('preparations').getAll().onsuccess=e=>set(e.target.result);});
  for(const r of records){if(!activePreparations.has(r.id)&&(options.forget||r.updated<cutoff))await erase(r.id);}
  let directory;
  try{directory=await opfsDirectory(false);}catch(e){if(e.name==='TimeoutError'&&!options.forget)return;throw e;}
  if(directory){
   const entries=directory.entries();
   for(;;){
    const next=await bounded(entries.next());if(next.done)break;
    const [name]=next.value;
    const match=/^output-(\d+)-[a-f0-9-]+$/.exec(name);
    if(match&&!activeOutputs.has(name)&&(options.forget||Number(match[1])<cutoff))await bounded(directory.removeEntry(name));
   }
  }
 }
 global.CipheroomStream=Object.freeze({format:FORMAT,chunkBytes:CHUNK,maxWireBytes:MAX_WIRE,bufferLimit:BUFFER_LIMIT,predictWireSize:wireSize,encryptToStore,readSlice,openMetadata,download,remove,cleanup});
})(window);
