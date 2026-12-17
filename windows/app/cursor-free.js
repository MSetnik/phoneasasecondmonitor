const {spawn}=require('node:child_process');

class CursorFreeFrames {
  constructor(file, area) {
    this.size=area.width*area.height*4;
    this.child=spawn(file,['cursor-free',area.name,String(area.width),String(area.height)],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    this.child.stdout.on('data',chunk=>{
      const frame=this.pending;
      if (!frame) {this.stop();return;}
      if (!frame.bytes) {
        const header=chunk[0];
        if (header===0 && chunk.length===1) {
          clearTimeout(frame.timer);this.pending=null;frame.resolve(null);return;
        }
        if (header!==1) {this.stop();return;}
        frame.bytes=Buffer.allocUnsafe(this.size);
        chunk=chunk.subarray(1);
      }
      if (frame.used+chunk.length>this.size) {this.stop();return;}
      chunk.copy(frame.bytes,frame.used);frame.used+=chunk.length;
      if (frame.used===this.size) {
        clearTimeout(frame.timer);this.pending=null;frame.resolve(frame.bytes);
      }
    });
    this.child.on('error',()=>this.stop());
    this.child.on('exit',()=>this.stop());
    this.child.stdin.on('error',()=>this.stop());
  }
  async prime() {
    this.first=await this.next();
    if(!this.first)throw Error('Cursor-free capture did not supply its first image.');
  }
  next() {
    if (this.closed || this.pending) return Promise.reject(Error('Cursor-free capture unavailable.'));
    if(this.first){const first=this.first;this.first=null;return Promise.resolve(first);}
    return new Promise((resolve,reject)=>{
      this.pending={resolve,reject,bytes:null,used:0,timer:setTimeout(()=>this.stop(),3000)};
      this.child.stdin.write(Buffer.from([1]));
    });
  }
  stop() {
    if (this.closed)return;
    this.closed=true;this.child.stdin.end();this.child.kill();
    if (this.pending) {
      clearTimeout(this.pending.timer);this.pending.reject(Error('Cursor-free capture ended.'));this.pending=null;
    }
  }
}
module.exports={CursorFreeFrames};
