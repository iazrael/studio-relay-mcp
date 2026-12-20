import { createHash } from 'node:crypto';
const waitMs=6000;
const keyPattern=/^[a-z][a-z0-9_]{0,47}$/;
export const optionKinds=['select','toggle','text','number','picker'];
const labels={select:'string',toggle:'boolean',text:'string',number:'number',picker:'string'};
const normalized=s=>s.trim().replace(/\s+/gu,' ').toLowerCase();
const exact=value=>new RegExp('^'+String(value).trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+')+'$','i');
const scalar=(value,type)=>typeof value===type && (type!=='number' || Number.isFinite(value))
  && (type!=='string' || value.length<=30000);

export function optionBindings(recipe,modelId) {
  const raw=recipe.options ?? {};
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('options 校准必须是对象。');
  const entries=Object.entries(raw);
  if (entries.length>32) throw new Error('一个工具最多可校准 32 项网页设置。');
  for (const [key,def] of entries) {
    const sel=value=>typeof value==='string' && Boolean(value.trim());
    if (!keyPattern.test(key) || !def || !Object.hasOwn(labels,def.type) || !sel(def.control)) throw new Error('网页选项校准无效：'+key+'。');
    for (const field of ['read','menu','choice','search','open','commit','dismiss']) {
      if (def[field]!==undefined && !sel(def[field])) throw new Error('网页选项 '+key+' 的定位无效。');
    }
    for (const field of ['commitKey','dismissKey']) {
      if (def[field]!==undefined && !['Enter','Escape','Tab'].includes(def[field])) throw new Error('网页选项 '+key+' 的按键不受支持。');
    }
    if (def.models!==undefined && (!Array.isArray(def.models) || !def.models.every(x=>typeof x==='string'))) throw new Error('网页选项 '+key+' 的模型列表无效。');
    if (Object.hasOwn(def,'default') && !scalar(def.default,labels[def.type])) throw new Error('网页选项 '+key+' 的默认值类型不正确。');
    if (def.open && !def.read && !def.dismiss && !def.dismissKey) throw new Error('面板式选项 '+key+' 必须配置安全关闭控件。');
    if (def.type==='picker' && !def.read) throw new Error('选择器 '+key+' 必须配置选中值的读回定位。');
    if (def.readAttribute!==undefined && !['value','aria-label','data-value','title'].includes(def.readAttribute)) throw new Error('网页选项 '+key+' 的读回属性不受支持。');
  }
  return Object.fromEntries(entries.filter(([,d])=>!d.models || d.models.includes(modelId)).sort(([a],[b])=>a.localeCompare(b,'en')));
}

export function listOptions(recipe,modelId) {
  return Object.entries(optionBindings(recipe,modelId)).map(([key,def])=>({
    key,type:labels[def.type],control:def.type,
    ...(typeof def.description==='string'?{description:def.description}:{}),
    ...(Object.hasOwn(def,'default')?{default:def.default}:{}),
  }));
}

export function resolveOptions(recipe,modelId,requested={}) {
  const bindings=optionBindings(recipe,modelId);
  if (!requested || typeof requested!=='object' || Array.isArray(requested)) throw new Error('options 必须是命名参数对象。');
  for (const [key,value] of Object.entries(requested)) {
    if (!Object.hasOwn(bindings,key)) throw new Error('当前工具或模型没有校准网页选项：'+key+'。');
    const def=bindings[key];
    if (!scalar(value,labels[def.type]) || (['select','picker'].includes(def.type) && !value.trim())) throw new Error('网页选项 '+key+' 的参数类型或内容无效。');
  }
  return Object.fromEntries(Object.entries(bindings).flatMap(([key,def])=>Object.hasOwn(requested,key)?[[key,requested[key]]]:Object.hasOwn(def,'default')?[[key,def.default]]:[]));
}

async function one(scope,selector) {
  return unique(scope.locator(selector).filter({visible:true}));
}
async function unique(locator) {
  await locator.first().waitFor({state:'visible',timeout:waitMs});
  if (await locator.count()!==1) throw new Error('网页控件或选项不唯一。');
  return locator;
}
const click=el=>el.click({timeout:waitMs});
const fill=(el,value)=>el.fill(String(value),{timeout:waitMs});
// 真机音色面板是 mat-dialog-container，关闭动画期间仍可见，会被通用弹窗守卫拦成
// “未识别弹窗”（ep05 临时绕过未固化，ep06 复发）。commit 提交后等面板真正关闭，上限 5s
// （复盘验收口径）；关闭卡住不在此抛错，交调用方 checkPage 弹窗守卫与 verifyOptions 判定。
async function waitPanelClosed(page,def) {
  if (!def.menu) return;
  try { await page.locator(def.menu).filter({visible:true}).first().waitFor({state:'hidden',timeout:5000}); }
  catch { /* 关闭卡住：由调用方判定。 */ }
}

async function valueOf(page,def) {
  const el=await one(page,def.read ?? def.control);
  if (def.type==='toggle') return el.evaluate(node=>{
    if (node.tagName==='INPUT' && node.type==='checkbox') return node.checked;
    const state=node.getAttribute('aria-checked') ?? node.getAttribute('aria-pressed');
    return state==='true' ? true : state==='false' ? false : null;
  },undefined,{timeout:waitMs});
  if (def.readAttribute) return el.getAttribute(def.readAttribute,{timeout:waitMs});
  return el.evaluate((node,isSelect)=>isSelect && node.tagName==='SELECT' ? node.selectedOptions[0]?.label : typeof node.value==='string'?node.value:node.innerText,def.type==='select',{timeout:waitMs});
}
const same=(def,actual,value)=>{
  if (def.type==='toggle') return actual===value;
  if (def.type==='number') return typeof actual==='string' && actual.trim()!=='' && Number(actual)===value;
  if (typeof actual!=='string') return false;
  if (def.type==='text') return actual.replace(/\r\n/g,'\n')===value.replace(/\r\n/g,'\n');
  return normalized(actual)===normalized(value);
};

async function inPanel(page,def,fn) {
  // A separate read-back locator can be read without opening the editor dialog.
  if (def.open) await click(await one(page,def.open));
  return fn();
}

async function selectOption(page,def,value) {
  const control=await one(page,def.control);
  if (def.type==='select' && await control.evaluate(el=>el.tagName==='SELECT',undefined,{timeout:waitMs})) {
    await control.selectOption({label:value},{timeout:waitMs});
    return;
  }
  await click(control);
  const menu=def.menu ? await one(page,def.menu) : page;
  if (def.search) await fill(await one(menu,def.search),value);
  const match=def.choice
    ? menu.locator(def.choice).filter({hasText:exact(value),visible:true})
    : menu.getByRole('option',{name:exact(value)}).filter({visible:true});
  await click(await unique(match));
}

export async function applyOptions(page,bindings,values) {
  for (const [key,value] of Object.entries(values)) {
    if (!Object.hasOwn(bindings,key)) throw new Error('本轮网页选项已不再校准：'+key+'。');
    const def=bindings[key];
    try {
      const apply=async()=>{
        const found=await valueOf(page,def);
        if (same(def,found,value)) return false;
        if (def.type==='toggle') {
          if (found!==true && found!==false) throw new Error('无法确认开关当前状态。');
          await click(await one(page,def.control));
        } else if (['select','picker'].includes(def.type)) await selectOption(page,def,value);
        else {
          const target=await one(page,def.control);
          await fill(target,value);
          if (def.commitKey) await target.press(def.commitKey,{timeout:waitMs});
        }
        return true;
      };
      if (def.open && def.read) {
        if (!same(def,await valueOf(page,def),value)) {
          await inPanel(page,def,async()=>{
            if (['text','number'].includes(def.type)) {
              const target=await one(page,def.control);
              await fill(target,value);
              if (def.commitKey) await target.press(def.commitKey,{timeout:waitMs});
            }
            else await apply();
            if (def.commit) {
              await click(await one(page,def.commit));
              await waitPanelClosed(page,def);
            } else if (def.dismiss) {
              await click(await one(page,def.dismiss));
              await waitPanelClosed(page,def);
            } else if (def.dismissKey) {
              await page.keyboard.press(def.dismissKey);
              await waitPanelClosed(page,def);
            } else if (def.commitKey) {
              await waitPanelClosed(page,def);
            }
          });
        }
      } else {
        await inPanel(page,def,async()=>{
          const changed=await apply();
          if (def.commit) {
            const commit=page.locator(def.commit).filter({visible:true});
            if (await commit.count()) {
              await click(await unique(commit));
              await waitPanelClosed(page,def);
              return;
            }
            if (!same(def,await valueOf(page,def),value)) throw new Error('选项未生效。');
          }
          if (def.open && def.dismiss) {
            await click(await one(page,def.dismiss));
            await waitPanelClosed(page,def);
          } else if (def.open && def.dismissKey) {
            await page.keyboard.press(def.dismissKey);
            await waitPanelClosed(page,def);
          } else if (changed && def.commitKey) {
            await waitPanelClosed(page,def);
          }
        });
      }
    } catch {
      throw new Error('无法设置网页选项 '+key+'：控件不可用、选项不唯一或当前值不受支持。');
    }
  }
}

export async function verifyOptions(page,bindings,values) {
  for (const [key,value] of Object.entries(values)) {
    const def=bindings[key];
    try {
      if (!def) throw new Error('missing binding');
      const actual=def.open && !def.read ? await inPanel(page,def,async()=>{
        const result=await valueOf(page,def);
        if (def.dismiss) { await click(await one(page,def.dismiss)); await waitPanelClosed(page,def); }
        else if (def.dismissKey) { await page.keyboard.press(def.dismissKey); await waitPanelClosed(page,def); }
        return result;
      }) : await valueOf(page,def);
      if (same(def,actual,value)) continue;
    } catch { /* Convert locator/customer data into a bounded, named error. */ }
    throw new Error('网页未确认本轮选项：'+key+'，未提交生成。');
  }
}

// Capture even options the caller omitted: a missing default is not proof of
// an edit. Store only a digest, never an unrequested draft/voice in the receipt.
const separateEditor=def=>def.read && def.read!==def.control && ['text','number'].includes(def.type);
export async function snapshotOptions(page,bindings) {
  const hashes={},unreadable=[];
  for(const [key,def] of Object.entries(bindings)) {
    try {
      const count=selector=>page.locator(selector).filter({visible:true}).count();
      if((def.open && (!def.read || await count(def.control))) || await count(def.read ?? def.control)!==1)
        throw new Error('unobservable');
      const raw=await valueOf(page,def);
      if(typeof raw!=='string' && typeof raw!=='boolean') throw new Error('missing value');
      const values=[def,raw];
      if(separateEditor(def) && await count(def.control))
        values.push(await valueOf(page,{...def,read:undefined,readAttribute:undefined}));
      hashes[key]=createHash('sha256').update(JSON.stringify(values)).digest('hex');
    } catch { unreadable.push(key); }
  }
  return {hashes,unreadable};
}

// Retirement is not preflight: never open a panel, click, dismiss or write.
// Missing baseline/readback is reason to keep the page, not permission to close.
export async function verifySavedOptions(page,bindings,values={},baseline) {
  const changed=()=>{throw new Error('网页选项已变化或无法只读核对，未关闭原标签页。');};
  if(baseline) {
    const current=await snapshotOptions(page,bindings);
    if(baseline.unreadable.length || current.unreadable.length ||
      JSON.stringify(current.hashes)!==JSON.stringify(baseline.hashes)) changed();
  }
  for(const key of new Set([...Object.keys(bindings),...Object.keys(values)])) {
    const def=bindings[key];
    if(!def) changed();
    if(!Object.hasOwn(values,key) && baseline?.hashes[key]) continue;
    if(!Object.hasOwn(values,key) || (def.open && !def.read)) changed();
    if(def.open && await page.locator(def.control).filter({visible:true}).count()) changed();
    if(!same(def,await valueOf(page,def),values[key])) changed();
    if(separateEditor(def) &&
      await page.locator(def.control).filter({visible:true}).count() &&
      !same(def,await valueOf(page,{...def,read:undefined,readAttribute:undefined}),values[key])) changed();
  }
}
