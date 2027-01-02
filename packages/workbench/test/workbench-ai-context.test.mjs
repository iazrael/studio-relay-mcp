import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotOf, buildContext, validateSuggestions} from '../backend/workbench-ai-context.mjs';

const shot = () => ({projectId:'p1',shotId:'original',prompt:'奶牛',narration:'旁白',locked:false,referenceVersions:['v1'],constraints:['保留造型']});
const setup = () => {
  const snapshot = snapshotOf(shot());
  const context = buildContext(snapshot,{requestId:'r1',shotId:'s1',intent:'调整镜头'});
  const reply = {requestId:'r1',shotId:'s1',baseVersion:context.baseVersion,suggestions:['低机位','横移','跟拍'].map((s,i)=>({id:String(i),reason:'调整画面',changes:{prompt:s},generationCount:1}))};
  return {snapshot,context,reply};
};
test('快照稳定、覆盖各字段，最小上下文隔离标识', () => {
  const original=shot(), snapshot=snapshotOf(original);
  assert.deepEqual(snapshot,snapshotOf({...original}));
  for (const [key,value] of Object.entries({projectId:'p2',shotId:'other',prompt:'新',narration:'新',locked:true,referenceVersions:['v2'],constraints:['新']}))
    assert.notEqual(snapshot.baseVersion,snapshotOf({...original,[key]:value}).baseVersion);
  const context=buildContext(snapshot,{requestId:'r1',shotId:'s1',intent:'调整'});
  assert.deepEqual(Object.keys(context),['requestId','shotId','baseVersion','intent','prompt','narration','constraints']);
  assert.throws(()=>buildContext(snapshotOf({...original,locked:true}),{requestId:'r1',shotId:'s1',intent:'调整'}));
  assert.throws(()=>buildContext({...snapshot,prompt:'伪造'},{requestId:'r1',shotId:'s1',intent:'调整'}));
  assert.throws(()=>snapshotOf({...original,extra:1}));
});
test('三项建议的差异来自快照', () => {
  const {context,reply}=setup();
  const result=validateSuggestions(JSON.stringify(reply),context);
  assert.deepEqual(result[0].diff,[{field:'prompt',before:'奶牛',after:'低机位'}]);
  assert.equal(result.length,3);
});
test('拒绝错误关联、无效内容和边界，错误不含原文', () => {
  const {context,reply}=setup();
  const cases=[r=>r.shotId='wrong',r=>r.suggestions.pop(),r=>r.suggestions.push(r.suggestions[0]),
    r=>r.suggestions[1].id=r.suggestions[0].id,r=>r.suggestions[1].changes=r.suggestions[0].changes,
    r=>r.suggestions[0].changes={prompt:'奶牛'},r=>r.suggestions[0].changes={prompt:'x'.repeat(2001)},
    r=>r.suggestions[0].generationCount=-1,r=>r.suggestions[0].generationCount=11,
    r=>r.suggestions[0].changes={path:'/tmp/a'},r=>r.suggestions[0].changes={prompt:'rm -rf /tmp/a'},r=>r.extra=true];
  for(const mutate of cases) { const copy=structuredClone(reply); mutate(copy); assert.throws(()=>validateSuggestions(JSON.stringify(copy),context)); }
  assert.throws(()=>validateSuggestions('{secret',context), e=>!e.message.includes('secret'));
});
