
export function makeBrowser(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;

// 普通局域网 HTTP 可用 getRandomValues，但不一定有 randomUUID。
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const focus = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;top:0;opacity:0';
  host.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('浏览器拒绝复制');
  } finally {
    field.remove();
    focus?.focus({preventScroll:true});
  }
}

const displaySeconds = value => String(Number(value.toFixed(2)));

function lightPreview() {
  return !!globalThis.document?.querySelector('meta[name="light-preview"]');
}

// One immutable scope per document. Switching opens a new document, never
// retargets a write already in flight. Keep foreign URLs and fragments untouched.
const workspaceId = scope.id;
function workspaceUrl(value) {
  if (!workspaceId || !value || String(value).startsWith('#')) return value;
  const url = new URL(value, location.href);
  if (url.origin !== location.origin ||
      !/^\/(?:$|(?:index|tasks|storyboard|ai)\.html$|api\/|media\/)/.test(url.pathname)) return value;
  if (url.searchParams.has('workspace') && url.searchParams.get('workspace') !== workspaceId)
    throw new Error('链接与当前工作区不一致。');
  url.searchParams.set('workspace', workspaceId);
  return url.pathname + url.search + url.hash;
}
function workspaceFetch(value, options) { return life.fetch(workspaceUrl(value), options); }
function isMediaUrl(value, id) {
  if (typeof value !== 'string' || !value.startsWith('/media/')) return false;
  const url = new URL(value, location.origin);
  return /^\/media\/[A-Za-z0-9_-]+$/.test(url.pathname) && (!id || url.pathname === '/media/'+id)
    && [...url.searchParams].every(([k,v]) => k==='workspace' && v===workspaceId);
}
function previewUrl(value, mode = 'proxy') {
  const scoped = workspaceUrl(value);
  if (!lightPreview() || !isMediaUrl(scoped)) return scoped;
  const url = new URL(scoped, location.origin);
  url.searchParams.set('preview',mode);
  return url.pathname + url.search + url.hash;
}
function thumbUrl(value) {
  const scoped = workspaceUrl(value);
  if (!isMediaUrl(scoped)) return scoped;
  const url = new URL(scoped, location.origin);
  url.searchParams.set('preview', 'thumb');
  return url.pathname + url.search + url.hash;
}

// Explicitly tear down HTMLMediaElements so iOS/WebKit releases hardware decoder
// instances immediately instead of keeping hidden/detached videos resident.
function releaseMedia(root) {
  if (!root) return;
  const nodes = root.matches?.('video,audio') ? [root] : [...root.querySelectorAll('video,audio')];
  for (const node of nodes) {
    try { node.pause(); } catch {}
    node.removeAttribute('src');
    try { node.load(); } catch {}
  }
}

// Pure dismissal of a dialog: one familiar X, named for assistive technology.
// Confirmation, cancellation of a job and undoable editing remain text actions.
function modalCloseButton(label,close){
  const button=document.createElement('button');
  button.type='button';button.className='modal-close';button.dataset.glyph='close';
  button.setAttribute('aria-label',label);button.title=label;button.onclick=close;
  return button;
}

return {uid,copyText,displaySeconds,lightPreview,workspaceId,workspaceUrl,workspaceFetch,isMediaUrl,previewUrl,thumbUrl,releaseMedia,modalCloseButton};

}
