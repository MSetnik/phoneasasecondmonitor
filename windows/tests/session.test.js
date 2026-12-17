const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {Sharing,layout}=require('../app/server');
test('folded and unfolded viewports, malformed headers and refresh targets',()=>{
 assert.deepEqual(layout('884x832@2',120),{width:1148,height:1080,fps:120});
 assert.deepEqual(layout('0x0@0',1),{width:1280,height:720,fps:60});
 assert.equal(layout('1500x800@3',90).width,1920);
 assert.deepEqual(layout('960x540@2',60,960),{width:1920,height:1080,fps:60,desktopPoints:960});
 assert.deepEqual(layout('904x756@2',60,800),{width:1292,height:1080,fps:60,desktopPoints:800});
 assert.deepEqual(layout('384x960@1',120,800),{width:384,height:960,fps:120,desktopPoints:960});
 for(const points of [800,960,1280]){
   for(const [quality,w,h] of [['sharp',1080,1298],['sharp1440',1440,1730],['fast',900,1082]]){
     const fold=layout('690x829@2.625',120,points,quality);
     assert.deepEqual(fold,{width:w,height:h,fps:120,quality,desktopPoints:points});
     const rotated=layout('829x690@2.625',60,points,quality);
     assert.deepEqual([rotated.width,rotated.height],[h,w]);
   }
 }
 for(const [view,w,h] of [['1920x1080@2',1920,1080],['540x960@3',1080,1920],['3200x1440@1',1920,864],['720x480@1',720,480]]){
   const size=layout(view,90,960,'sharp');
   assert.deepEqual([size.width,size.height],[w,h]);
 }
 for(const [view,w,h] of [['1920x1080@2',2560,1440],['540x960@3',1440,2560],['3200x1440@1',2560,1152],['720x480@1',720,480]]){
   const size=layout(view,60,960,'sharp1440');
   assert.deepEqual([size.width,size.height],[w,h]);
 }
 const fold=layout('904x756@3',120,960);
 assert.ok(Math.ceil(fold.width/16)*Math.ceil(fold.height/16)*120<=983040);
});
test('a LAN viewer must pair, obtain desktop approval and receive its own input grant',async t=>{
 let left=1200,input=0,stopped=0;
 const enabledViewers=new Set();
 const share=new Sharing({touchAllowed:id=>enabledViewers.has(id),
   rememberTouch(id,on){if(on)enabledViewers.add(id);else enabledViewers.delete(id);},remaining:()=>left,changed(){},startMedia:async size=>size,stopMedia(){stopped++;},
   sendInput:async()=>{input++;return {status:204};},media:async op=>op==='jpeg'?Uint8Array.from([255,216,255,217]):null});
 await share.listen('127.0.0.1',0,path.resolve(__dirname,'../viewer'));t.after(()=>share.close());
 const url='http://'+share.address;
 const call=(path,method='GET',headers={},body)=>fetch(url+path,{method,headers,body});
 assert.equal((await call('/')).status,200);
 assert.equal((await call('/frame')).status,403);
 assert.equal((await call('/pair','POST',{'X-Pair-Code':share.code,Origin:'http://other.invalid'})).status,403);
 assert.equal((await call('/pair','POST',{'X-Pair-Code':'no'})).status,403);
 const viewerKey='ab'.repeat(32);
 const pair=await call('/pair','POST',{'X-Pair-Code':share.code,'X-Viewer-Key':viewerKey});assert.equal(pair.status,200);
 const auth={Authorization:'Bearer '+await pair.text()};
 assert.equal((await call('/frame','GET',auth)).status,202);
 assert.equal((await call('/keyboard','POST',auth,'{}')).status,403);
 assert.equal(share.peer.preferredTouch,false);
 await share.approve(true);
 const frame=await call('/frame','GET',auth);assert.equal(frame.status,200);assert.equal(frame.headers.get('X-Demo-Remaining'),'1200');
 const grant=frame.headers.get('X-Touch-Grant');
 assert.ok(grant);assert.equal((await call('/touch','POST',auth,'{}')).status,403);
 assert.equal((await call('/touch','POST',{...auth,'X-Touch-Grant':grant},'{}')).status,204);assert.equal(input,1);
 const old=share.peer;left=0;
 assert.equal((await call('/frame','GET',auth)).status,402);assert.equal(stopped,1);
 assert.equal((await share.input(old,'touch',grant,{},true)).status,403);
 left=300;assert.equal((await call('/frame','GET',auth)).status,403);
 async function reconnect(key){
   share.reset();
   const headers={'X-Pair-Code':share.code};if(key)headers['X-Viewer-Key']=key;
   assert.equal((await call('/pair','POST',headers)).status,200);
   assert.equal(share.peer.approved,false);
   return share.peer.preferredTouch;
 }
 for(const key of ['cd'.repeat(32),null,'malformed']){
   assert.equal(await reconnect(key),false,'Another browser at the same IP starts off.');
 }
 assert.equal(await reconnect(viewerKey),true);
 assert.equal((await share.input(share.peer,'touch',grant,{},true)).status,403);
 await share.approve(true);
 assert.notEqual(share.peer.grant,grant);
 assert.equal((await share.input(share.peer,'touch',grant,{},true)).status,403);
 share.setTouch(share.peer,false);
 assert.equal(await reconnect(viewerKey),false);
 await share.approve(true);
 assert.equal(await reconnect(viewerKey),true);
 await share.approve(false);
 assert.equal(await reconnect(viewerKey),false);
});
