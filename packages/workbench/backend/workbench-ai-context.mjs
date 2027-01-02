import {createHash} from 'node:crypto';

const fail = () => { throw new Error('无效的镜头快照或建议'); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, required, optional = []) => object(value) && required.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => required.includes(k) || optional.includes(k));
const text = (value, max, empty = false) => typeof value === 'string' && value.length <= max && (empty || value.trim().length > 0);
const identifier = value => text(value, 128) && /^[\w-]+$/.test(value);
const list = value => Array.isArray(value) && value.length <= 100 && value.every(x => text(x, 2000));
const unsafe = value => /(?:^|\s)(?:\.{0,2}\/|~\/|[a-z]:[\\/])|(?:^|\s)(?:rm|mv|cp|curl|wget|sudo|chmod|bash|sh|powershell|python|node)\s|`|\$\(/im.test(value);

export function snapshotOf(shot) {
  const fields = ['projectId','shotId','prompt','narration','locked','referenceVersions','constraints'];
  if (!keys(shot, fields) || !identifier(shot.projectId) || !identifier(shot.shotId) ||
      !text(shot.prompt, 2000, true) || !text(shot.narration, 2000, true) ||
      typeof shot.locked !== 'boolean' || !list(shot.referenceVersions) || !list(shot.constraints)) fail();
  const canonical = {projectId:shot.projectId, shotId:shot.shotId, prompt:shot.prompt, narration:shot.narration,
    locked:shot.locked, referenceVersions:[...shot.referenceVersions], constraints:[...shot.constraints]};
  return {...canonical, baseVersion:createHash('sha256').update(JSON.stringify(canonical)).digest('hex')};
}

export function buildContext(snapshot, {requestId, shotId, intent} = {}) {
  if (!object(snapshot)) fail();
  const {baseVersion, ...shot} = snapshot;
  const checked = snapshotOf(shot);
  if (checked.baseVersion !== baseVersion || checked.locked || !identifier(requestId) || !identifier(shotId) || !text(intent, 2000)) fail();
  return {requestId, shotId, baseVersion, intent, prompt:checked.prompt, narration:checked.narration, constraints:checked.constraints};
}

export function validateSuggestions(raw, context) {
  if (typeof raw !== 'string' || raw.length > 50000 || !keys(context, ['requestId','shotId','baseVersion','intent','prompt','narration','constraints']) ||
      !identifier(context.requestId) || !identifier(context.shotId) || !text(context.baseVersion, 128) || !text(context.intent, 2000) ||
      !text(context.prompt, 2000, true) || !text(context.narration, 2000, true) || !list(context.constraints)) fail();
  let result;
  try { result = JSON.parse(raw); } catch { fail(); }
  if (!keys(result, ['requestId','shotId','baseVersion','suggestions']) || result.requestId !== context.requestId ||
      result.shotId !== context.shotId || result.baseVersion !== context.baseVersion || !Array.isArray(result.suggestions) || result.suggestions.length !== 3) fail();
  const ids = new Set(), changesSeen = new Set();
  return result.suggestions.map(item => {
    if (!keys(item, ['id','reason','changes','generationCount']) || !identifier(item.id) || ids.has(item.id) ||
        !text(item.reason, 500) || unsafe(item.reason) || !Number.isSafeInteger(item.generationCount) || item.generationCount < 0 || item.generationCount > 10 ||
        !keys(item.changes, [], ['prompt','narration']) || !Object.keys(item.changes).length) fail();
    ids.add(item.id);
    const diff = [];
    for (const field of ['prompt','narration']) {
      if (!Object.hasOwn(item.changes, field)) continue;
      const after = item.changes[field];
      if (!text(after, 2000) || unsafe(after) || after === context[field]) fail();
      diff.push({field, before:context[field], after});
    }
    const signature = JSON.stringify(diff.map(({field, after}) => [field, after]));
    if (changesSeen.has(signature)) fail();
    changesSeen.add(signature);
    return {id:item.id, reason:item.reason, generationCount:item.generationCount, diff};
  });
}
