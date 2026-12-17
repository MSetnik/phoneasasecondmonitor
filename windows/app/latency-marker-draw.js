const bars=document.querySelector('canvas').getContext('2d',{alpha:false});
function drawMarker(word){
  for(let x=0;x<20;x++){
    bars.fillStyle=(word & (1 << (19-x)))?'white':'black';
    bars.fillRect(x,0,1,1);
  }
}
