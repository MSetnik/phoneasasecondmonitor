const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../viewer/controls.js'),'utf8');

test('a 532×400 fallback on a portrait Fold keeps square pixels, cursor and touch aligned',()=>{
  const browser={window:{addEventListener(){},PointerEvent:true},document:{addEventListener(){}},setTimeout,clearTimeout,setInterval,clearInterval};
  vm.runInNewContext(code,browser);
  const handlers={},surface={clientWidth:690,clientHeight:829,dataset:{},classList:{toggle(){}},
    addEventListener:(key,fn)=>handlers[key]=fn,removeEventListener(){},querySelector:()=>({hidden:true,style:{}}),
    setPointerCapture(){},hasPointerCapture(){return false;},getBoundingClientRect(){return {left:0,top:0};}};
  const videoEvents={};
  const movie={hidden:false,videoWidth:532,videoHeight:400,style:{},addEventListener:(name,fn)=>videoEvents[name]=fn};
  const button={},picture={addEventListener(){}},pointer={hidden:true,style:{}};
  const geo=browser.displayGeometry(surface,movie,picture,button);
  const cursor=browser.displayCursor(geo,pointer);
  const sent=[],noop=()=>{},channel={touchWindow:()=>16,touch:(_,command,done)=>{sent.push(command);done({status:204});}};
  const touch=browser.displayTouch(surface,()=>'',{},noop,noop,()=>true,noop,()=>channel,cursor,geo);
  touch.enable('test');
  const close=(actual,want)=>assert.ok(Math.abs(actual-want)<0.01);
  function tap(x,y) {
    const event={clientX:x,clientY:y,isPrimary:true,button:0,pointerId:1,pointerType:'mouse',timeStamp:1,preventDefault(){}};
    handlers.pointerdown(event);handlers.pointerup(event);
  }
  const fill=geo.bounds();
  close(fill.width/fill.height,532/400);close(fill.height,829);assert.ok(fill.left<0);
  tap(0,414.5);
  close(sent.at(-1).x,-fill.left/fill.width);close(sent.at(-1).y,0.5);
  cursor.receive('1000,0,32768');
  close(Number(pointer.style.transform.match(/translate3d\(([-\d.]+)/)[1]),fill.left);
  button.onclick();
  const fit=geo.bounds();
  close(fit.width,690);close(fit.width/fit.height,532/400);assert.ok(fit.top>0);
  const count=sent.length;
  tap(345,0);assert.equal(sent.length,count);
  tap(0,fit.top);close(sent.at(-1).x,0);close(sent.at(-1).y,0);

  geo.setDesktop(1080,1298);
  const native=geo.bounds();
  for(const [w,h] of [[900,1082],[720,865],[1080,1298]]){
    movie.videoWidth=w;movie.videoHeight=h;videoEvents.resize();
    assert.deepEqual(geo.bounds(),native);
    assert.equal(movie.style.left,native.left+'px');
    assert.equal(movie.style.width,native.width+'px');
    assert.equal(movie.style.objectFit,'fill');
  }
  function swipe(moves){
    const first={clientX:200,clientY:220,isPrimary:true,button:0,pointerId:2,pointerType:'touch',timeStamp:12,preventDefault(){}};
    const from=sent.length;
    handlers.pointerdown(first);
    let last;for(const [x,y] of moves){last={...first,clientX:x,clientY:y};handlers.pointermove(last);}
    handlers.pointerup(last);
    return sent.slice(from).filter(c=>c.action==='scroll');
  }
  const vertical=swipe([[202,206],[204,180],[200,155]]);
  assert.equal(vertical.length,3);
  assert.deepEqual(vertical.map(c=>c.beginScroll),[true,undefined,undefined]);
  assert.ok(vertical.every(c=>c.dx===0 && c.dy<0));
  assert.ok(swipe([[223,222],[249,228]]).every(c=>c.dx>0 && c.dy===0));
  assert.ok(swipe([[225,239],[246,251]]).every(c=>c.dx>0 && c.dy>0));
});
