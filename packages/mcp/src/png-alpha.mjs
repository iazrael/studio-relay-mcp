import { PNG } from 'pngjs';

export function requireTransparentPng(buffer) {
  const rejected=()=>new Error('要求透明背景，但下载产物不是同时含可见像素和透出区域的 PNG。');
  if (buffer.length<33 || buffer.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'
      || buffer.toString('ascii',12,16)!=='IHDR') throw rejected();
  const width=buffer.readUInt32BE(16), height=buffer.readUInt32BE(20);
  if (!width || !height || width*height>67_108_864) throw new Error('PNG 尺寸超出透明度验收上限。');
  let image;
  try { image=PNG.sync.read(buffer); }
  catch { throw rejected(); }
  let transparent=false,visible=false;
  for (let i=3;i<image.data.length;i+=4) {
    const a=image.data[i];
    if (a<255) transparent=true;
    if (a>0) visible=true;
    if (transparent && visible) return;
  }
  throw rejected();
}
