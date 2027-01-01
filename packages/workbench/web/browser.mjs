// 普通局域网 HTTP 可用 getRandomValues，但不一定有 randomUUID。
export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const focus = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('浏览器拒绝复制');
  } finally {
    field.remove();
    focus?.focus({preventScroll:true});
  }
}

export function lightPreview() {
  return !!globalThis.document?.querySelector('meta[name="light-preview"]');
}

export function previewUrl(url, mode = 'proxy') {
  return lightPreview() && /^\/media\/[A-Za-z0-9_-]+$/.test(url) ? url + '?preview=' + mode : url;
}

// Pure dismissal of a dialog: one familiar X, named for assistive technology.
// Confirmation, cancellation of a job and undoable editing remain text actions.
export function modalCloseButton(label,close){
  const button=document.createElement('button');
  button.type='button';button.className='modal-close';button.dataset.glyph='close';
  button.setAttribute('aria-label',label);button.title=label;button.onclick=close;
  return button;
}
