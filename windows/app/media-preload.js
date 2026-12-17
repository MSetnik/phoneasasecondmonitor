const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('capture',{
  listen:fn=>ipcRenderer.on('capture-command',(_,request)=>fn(request)),
  reply:(id,result,error)=>ipcRenderer.send('capture-reply',{id,result,error}),
  cleanFrame:()=>ipcRenderer.invoke('capture-clean-frame'),
  onCursor:fn=>ipcRenderer.on('cursor-position',(_,packet)=>fn(packet)),
  input:(id,message)=>ipcRenderer.invoke('capture-input',id,message)
});
