const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const processes=require('node:child_process');

test('cursor-free capture keeps its priming frame, skips repeats and handles split pipe writes',async t=>{
  const child=new EventEmitter();
  child.stdout=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
  t.mock.method(processes,'spawn',()=>child);
  const {CursorFreeFrames}=require('../app/cursor-free');
  const frames=new CursorFreeFrames('MonitorHost',{name:'test',width:2,height:1});
  t.after(()=>frames.stop());
  const prime=frames.prime();
  child.stdout.write(Buffer.from([1]));
  child.stdout.write(Buffer.from([1,2,3]));
  child.stdout.write(Buffer.from([4,5,6,7,8]));
  await prime;
  assert.deepEqual(await frames.next(),Buffer.from([1,2,3,4,5,6,7,8]));
  const idle=frames.next();child.stdout.write(Buffer.from([0]));
  assert.equal(await idle,null);
  const changed=frames.next();child.stdout.write(Buffer.from([1,8,7,6,5,4,3,2,1]));
  assert.deepEqual(await changed,Buffer.from([8,7,6,5,4,3,2,1]));
  const pending=frames.next();child.emit('exit');
  await assert.rejects(pending,/ended/);
});
