import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const issue = '第91期-雨巷验收片';
const example = fileURLToPath(new URL('../../../../examples/demo/', import.meta.url));

export function makeFixture(projects) {
  const dir = join(projects, issue, '制作');
  for (const folder of ['assets', 'audio']) mkdirSync(join(dir, folder), {recursive: true});
  const ff = (...args) => execFileSync(process.env.FFMPEG || 'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], {timeout: 60_000});
  copyFileSync(join(example, 'jiangnan-narration.wav'), join(dir, 'audio/voice.wav'));
  ff('-i', join(example,'jiangnan-portrait.jpg'), '-vf','scale=270:480', '-frames:v','1', join(dir,'assets/portrait.jpg'));
  // Distinct moving frames make the video distinguishable from the still; no remote assets.
  ff('-f','lavfi','-i','testsrc2=s=270x480:r=24','-t','5','-c:v','libx264','-pix_fmt','yuv420p',
    '-movflags','+faststart',join(dir,'assets/moving.mp4'));
  ff('-f','lavfi','-i','color=c=0x1fc45a:s=270x480:r=24','-t','5','-c:v','libx264','-pix_fmt','yuv420p',
    '-movflags','+faststart',join(dir,'assets/green.mp4'));
  ff('-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','40','-c:a','pcm_s16le', join(dir,'audio/silent.wav'));
  const shots = Array.from({length:10}, (_,i) => ({
    id: 'shot-' + String(i+1).padStart(2,'0'), source: i === 2 ? 'assets/moving.mp4':'assets/portrait.jpg',
    start:i*4, end:(i+1)*4,
  }));
  const captions = shots.map((shot,i) => ({shotId:shot.id,start:shot.start,end:shot.end,text:'雨巷镜头 ' + (i+1)}));
  const draft = {shots,captions,voiceover:'audio/voice.wav',bgm:'audio/silent.wav'};
  const save = (name,value) => writeFileSync(join(dir,name),JSON.stringify(value));
  save('draft.json',draft);
  save('project.json',{...draft,shots:shots.map((shot,i)=>({...shot,narration:captions[i].text,
    flow:{prompt:'雨巷晨光',duration_seconds:4}}))});
  save('production.json',{videos:[...shots.filter(s=>s.id!=='shot-03').map(shot=>({id:'V-'+shot.id,shot:shot.id})),
    {id:'Take A',shot:'shot-03',source:'assets/moving.mp4'}, {id:'Take B',shot:'shot-03',source:'assets/green.mp4'}]});
  return dir;
}
export const originals = ['draft.json','project.json','production.json','assets/moving.mp4','assets/green.mp4',
  'assets/portrait.jpg','audio/voice.wav','audio/silent.wav'];
export function hashes(dir) {
  return Object.fromEntries(originals.map(name=>[name,createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')]));
}
