'use strict';
// Landscape bounds rotate with the phone. One uniform scale keeps pixels square.
const videoHeights={sharp:[1080,960,900,720],sharp1440:[1440,1200,1080,720],fast:[900,810,720,720]};
function videoDownscale(width,height,quality,detail=0){
  const shortLimit=videoHeights[quality][detail];
  return Math.max(1,Math.min(width,height)/shortLimit,Math.max(width,height)/(shortLimit*16/9));
}
if(typeof module!=='undefined')module.exports={videoDownscale};
