import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline } from './fixtures/legacy-web/timeline.mjs';
import { readTimeline } from '../backend/workbench-timeline.mjs';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('原稿与预排分离，字幕和超长音轨保留工程时间', () => {
  const shots = [{id:'a', start:0, end:4, duration:6}, {id:'b', start:4, end:8, duration:4}];
  const captions = [{start:3, end:7, text:'跨镜'}];
  const voice = [{start:0, end:15, text:'配音'}];
  const original = buildTimeline({shots, captions, voice});
  const draft = buildTimeline({shots, captions, voice, mode:'draft'});
  assert.equal(original.picture[1].start, 4);
  assert.equal(draft.picture[1].start, 6);
  assert.deepEqual(draft.captions, captions);
  assert.equal(draft.captions.length, 1);
  assert.deepEqual(draft.voice, voice);
  assert.equal(draft.end, 15);
});

test('固定来源投影保留原始字幕，忽略非法路径和链接', async t => {
  const root = await mkdtemp(join(tmpdir(), 'timeline-project-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const dir = join(root,'第1期-测试','制作'); await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'draft.json'), JSON.stringify({captions:[{start:3,end:7,text:'跨镜'},{start:9,end:2,text:'无效'}]}));
  await writeFile(join(dir,'project.json'), JSON.stringify({voiceover:'../secret',bgm:'assets/music.wav'}));
  assert.deepEqual(await readTimeline(root,'第1期-测试'), {captions:[{start:3,end:7,text:'跨镜'}],voiceover:null,bgm:'assets/music.wav',bgmEnd:null});
  await mkdir(join(root,'第2期-链接'));
  await symlink(dir,join(root,'第2期-链接','制作'));
  assert.deepEqual(await readTimeline(root,'第2期-链接'), {captions:[],voiceover:null,bgm:null});
});

test('未知时长及其后镜头待定位，原稿间隙和重叠保留', () => {
  const shots = [{id:'a', start:1, end:4, duration:3}, {id:'b', start:3, end:5, duration:0}, {id:'c', start:8, end:9, duration:1}];
  const draft = buildTimeline({shots, mode:'draft'});
  assert.deepEqual(draft.unplaced.map(x => x.id), ['b','c']);
  assert.deepEqual(buildTimeline({shots}).picture.map(x => [x.start,x.end]), [[1,4],[3,5],[8,9]]);
  assert.equal(buildTimeline({shots:[]}).end, 0);
});
