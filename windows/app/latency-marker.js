const {BrowserWindow}=require('electron');
const path=require('node:path');
class LatencyMarker {
  end(){
    clearInterval(this.motion);clearTimeout(this.expiry);
    if(this.window && !this.window.isDestroyed())this.window.destroy();
    this.window=null;
  }
  async show(bounds,tag,step){
    clearTimeout(this.expiry);
    this.expiry=setTimeout(()=>this.end(),20000);
    const {x,y,width,height}=bounds;
    const motion=step===25;
    const box={x:x+Math.round(width*(motion || step%2===0 ? 0.12 : 0.52)),
      width:Math.max(20,Math.round(width*0.36)),height:Math.max(8,Math.round(height*(motion?0.18:0.05)))};
    const baseline=y+Math.round((height-box.height)/2);
    box.y=baseline;
    let win=this.window;
    if(!win){
      this.window=win=new BrowserWindow({...box,show:false,frame:false,focusable:false,
        roundedCorners:false,hasShadow:false,skipTaskbar:true,alwaysOnTop:true,backgroundColor:'#000000',
        webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
      win.setMenu(null);win.setIgnoreMouseEvents(true);
      await win.loadFile(path.join(__dirname,'latency-marker.html'));
    }
    if(win!==this.window || win.isDestroyed())throw Error('Response test ended.');
    const started=performance.now();
    const word=(motion?0xB0000:0xA0000) | tag<<8;
    win.setBounds(box);
    await win.webContents.executeJavaScript('drawMarker('+ (motion?word:word|(step<<3)|5) +')');
    if(win!==this.window || win.isDestroyed())throw Error('Response test ended.');
    win.showInactive();
    if(motion){
      let drawing=false;
      this.motion=setInterval(()=>{
        if(drawing || win.isDestroyed())return;
        const frame=Math.min(180,Math.floor((performance.now()-started)*0.06));
        win.setBounds({...box,y:baseline+Math.round(Math.sin(frame*Math.PI/48)*0.075*height)});
        drawing=true;
        win.webContents.executeJavaScript('drawMarker('+(word|frame)+')').catch(()=>{}).finally(()=>{drawing=false;});
        if(frame===180)clearInterval(this.motion);
      },1000/60);
    }
    return started;
  }
}
module.exports={LatencyMarker};
