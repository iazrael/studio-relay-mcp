import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionBindings, resolveOptions, applyOptions, verifyOptions } from '../src/options.mjs';

const profile={options:{
  resolution:{type:'select',control:'#resolution',default:'1K'},
  background:{type:'select',control:'#background',models:['image-model']},
  grounding:{type:'toggle',control:'#grounding',default:false},
  output_length:{type:'number',control:'#output'},
  voice:{type:'picker',control:'#voice',read:'#voice',search:'#query'},
}};

test('只接受已校准键和当前模型；默认值可覆盖但不硬编码选项',()=>{
  assert.deepEqual(resolveOptions(profile,'image-model',{background:'Transparent',resolution:'8K'}),{
    background:'Transparent',grounding:false,resolution:'8K',
  });
  assert.throws(()=>resolveOptions(profile,'other-model',{background:'Transparent'}),/没有校准/);
  assert.throws(()=>resolveOptions(profile,'image-model',{grounding:'false'}),/参数类型/);
  assert.throws(()=>resolveOptions(profile,'image-model',{selector:'#run'}),/没有校准/);
});

function UI() {
  let current='Mako', search='', opened=false, enabled=false, length='123';
  const voices=['Mako','Xu (studio)','Xu other'];
  function loc(read) {
    return {
      filter(){return this},first(){return loc(()=>read().slice(0,1))},
      count(){return read().length},waitFor(){if (!read().length) throw Error('missing')},
      evaluate(fn,arg){return fn(read()[0].node(),arg)},
      fill(v){read()[0].fill(v)},click(){read()[0].click()},
    };
  }
  return {
    selected:()=>({current,enabled,length}),
    externallyChange:()=>{current='Mako';},
    locator:s=>loc(()=>({
      '#voice':[{node:()=>({innerText:current}),click:()=>{opened=true}}],
      '#query':opened?[{fill:v=>{search=v}}]:[],
      '#grounding':[{node:()=>({getAttribute:()=>String(enabled)}),click:()=>{enabled=!enabled}}],
      '#output':[{node:()=>({value:length}),fill:v=>{length=v}}],
    })[s] ?? []),
    getByRole:(role,{name})=>loc(()=>opened && role==='option'
      ? voices.filter(v=>v.includes(search)&&name.test(v)).map(v=>({click:()=>{current=v;opened=false}})) : []),
  };
}
test('搜索并精确选择同名相近音色；开关、数字读回；外部改动拒绝发送',async()=>{
  const bindings=optionBindings(profile,'image-model'),page=UI();
  const values={voice:'Xu (studio)',grounding:true,output_length:777};
  await applyOptions(page,bindings,values);
  await verifyOptions(page,bindings,values);
  assert.deepEqual(page.selected(),{current:'Xu (studio)',enabled:true,length:'777'});
  page.externallyChange();
  await assert.rejects(verifyOptions(page,bindings,values),/voice，未提交/);
  await assert.rejects(applyOptions(page,bindings,{voice:'Xu'}),/无法设置.*voice/);
});
