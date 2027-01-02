// Inspect the actual media being played, not the request's claimed mute flags.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export const mixedVideo = page=>page.locator('.timeline-preview--continuous video');
export async function decodedMix(page) {
  const video=mixedVideo(page);
  await video.waitFor({timeout:30000});
  await page.waitForFunction(()=>{const v=document.querySelector('.timeline-preview--continuous video');return v&&v.readyState>=2&&!v.seeking;},null,{timeout:30000});
  const url=await video.evaluate(v=>v.currentSrc);
  assert.match(url,/\/timeline-preview\/[a-f0-9]{64}\/media(?:\?|$)/);
  const response=await page.request.get(url);
  assert.equal(response.status(),200);
  const tmp=await mkdtemp(join(tmpdir(),'wb-mix-evidence-'));
  try {
    const file=join(tmp,'mix.mp4');await writeFile(file,await response.body());
    const pcm=execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-i',file,'-vn','-ac','1','-ar','24000','-f','s16le','pipe:1'],{maxBuffer:8*1024*1024});
    return {url, amplitude(frequency,start,end){
      const a=Math.round(start*24000),b=Math.round(end*24000);assert.ok(a>=0&&b>a&&b*2<=pcm.length);
      let sin=0,cos=0;
      for(let i=a;i<b;i++){const sample=pcm.readInt16LE(i*2)/32768,angle=2*Math.PI*frequency*i/24000;sin+=sample*Math.sin(angle);cos+=sample*Math.cos(angle);}
      return 2*Math.hypot(sin,cos)/(b-a);
    }};
  }finally{await rm(tmp,{recursive:true,force:true});}
}
