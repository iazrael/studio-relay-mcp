import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Studio } from '../src/studio.mjs';
import { audioFormat } from '../src/audio.mjs';

test('TTS 修复实测的 24kHz 单声道 byteRate，保护原轮次，拒绝截断',async t=>{
  const root=await mkdtemp(join(tmpdir(),'relay-tts-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const studio=new Studio(root,{});
  const wav=Buffer.concat([Buffer.from('52494646e86f390057415645666d74201000000001000100c05d0000007701000200100064617461c06f3900','hex'),Buffer.alloc(2400)]);
  wav.writeUInt32LE(wav.length-8,4);
  wav.writeUInt32LE(wav.length-44,40);
  const player={readyState:4,duration:0.05};
  let button=true;
  const locator={count:async()=>1,filter:()=>locator,first:()=>locator,waitFor:async()=>{},click:async()=>{},evaluate:(fn,arg)=>fn(player,arg)};
  const result={locator:selector=>selector==='audio'||button?locator:{filter:()=>({count:async()=>0})}};
  const page={waitForEvent:async()=>({saveAs:path=>writeFile(path,wav)})};
  const setAudio=data=>{
    player.src='data:audio/wav;base64,'+data.toString('base64');
    return createHash('sha256').update(player.src).digest('hex');
  };
  const save=(id,key)=>studio.saveArtifact({id,kind:'tts'},{downloadTimeoutMs:2000},{download:'button'},null,page,result,key);
  const key=setAudio(wav);
  const downloaded=await readFile((await save('first',key)).path);
  assert.equal(audioFormat(downloaded),'wav');
  assert.equal(downloaded.readUInt32LE(28),48000);
  button=false;
  assert.deepEqual(await readFile((await save('second',key)).path),downloaded);
  const bad=setAudio(wav.subarray(0,-1));
  await assert.rejects(save('changed',key),/音频已变化/);
  await assert.rejects(save('broken',bad),/音频数据不完整/);
});
