import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, link } from 'node:fs/promises';
import { dirname, basename, extname, join } from 'node:path';

export const artifactLimit=80*1024*1024;
class InvalidArtifact extends Error {}

async function mp4Layout(file,bytes) {
  // Top-level framing alone can't prove decodability. It does reject headers
  // masquerading as MP4 and obvious truncation, including a missing moov/mdat.
  const box=Buffer.alloc(16);
  let at=0, ftyp=false, moov=false, mdat=false;
  for(let n=0;at<bytes;n++) {
    if(n>=20480 || bytes-at<8) throw new InvalidArtifact();
    const {bytesRead}=await file.read(box,0,Math.min(16,bytes-at),at);
    if(bytesRead<8) throw new InvalidArtifact();
    let size=box.readUInt32BE(0), header=8;
    const kind=box.toString('ascii',4,8);
    if(size===1) {
      if(bytesRead<16) throw new InvalidArtifact();
      size=Number(box.readBigUInt64BE(8));
      header=16;
    } else if(size===0) size=bytes-at;
    if(size<header || size>bytes-at) throw new InvalidArtifact();
    if(at===0 && kind!=='ftyp') throw new InvalidArtifact();
    if(kind==='ftyp' && size>=header+8) ftyp=true;
    if(kind==='moov' && size>header) moov=true;
    if(kind==='mdat' && size>header) mdat=true;
    at+=size;
  }
  if(!ftyp || !moov || !mdat) throw new InvalidArtifact();
}


async function imageLayout(file,bytes) {
  if(bytes<20) throw new InvalidArtifact();
  const head=Buffer.alloc(16), tail=Buffer.alloc(12);
  if((await file.read(head,0,head.length,0)).bytesRead!==head.length ||
     (await file.read(tail,0,tail.length,bytes-tail.length)).bytesRead!==tail.length) throw new InvalidArtifact();
  if(!imageEnvelope(head,tail,bytes))throw new InvalidArtifact();
}

// Same container checks are used when sealing uploaded reference images.
export function imageEnvelope(head,tail,bytes) {
  if(bytes<20||head.length!==16||tail.length!==12)return null;
  const png=head.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  const jpg=head[0]===255 && head[1]===216 && head[2]===255;
  const webp=head.toString('ascii',0,4)==='RIFF' && head.toString('ascii',8,12)==='WEBP';
  if(png && head.readUInt32BE(8)===13 && head.toString('ascii',12,16)==='IHDR' &&
     tail.equals(Buffer.from('0000000049454e44ae426082','hex'))) return 'png';
  if(jpg && tail[10]===255 && tail[11]===217) return 'jpg';
  if(webp && head.readUInt32LE(4)+8===bytes) return 'webp';
  return null;
}

export async function artifactFingerprint(path,{mp4=false,image=false}={}) {
  if(typeof path!=='string' || !path) return null;
  let file;
  try {
    // Do not follow a stale output symlink, nor wait on a named pipe.
    file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const before=await file.stat();
    const bytes=before.size;
    if(!before.isFile() || !bytes || bytes>artifactLimit) return null;
    if(mp4) await mp4Layout(file,bytes);
    if(image) await imageLayout(file,bytes);
    const hash=createHash('sha256');
    let seen=0;
    for await (const part of file.createReadStream({autoClose:false,start:0,end:bytes-1})) {
      seen+=part.length;
      hash.update(part);
    }
    const after=await file.stat();
    if(seen!==bytes || after.size!==bytes || after.mtimeMs!==before.mtimeMs || after.ctimeMs!==before.ctimeMs) return null;
    return {bytes,sha256:hash.digest('hex')};
  } catch(error) {
    if(error instanceof InvalidArtifact || ['ENOENT','ENOTDIR','ELOOP','EISDIR'].includes(error.code)) return null;
    throw error;
  } finally { await file?.close(); }
}

export async function publishArtifact(tmp,path,{mp4=false,image=false,recovery}={}) {
  const identity=await artifactFingerprint(tmp,{mp4,image});
  if(!identity) throw new Error('下载的产物不完整或文件结构无效。');
  if(recovery?.sha256 && (identity.sha256!==recovery.sha256 || identity.bytes!==recovery.bytes))
    throw new Error('补下载内容与原任务文件指纹不一致，未保存新文件。');
  const matches=async candidate=>(await artifactFingerprint(candidate))?.sha256===identity.sha256;
  try { await link(tmp,path); }
  catch(error) {
    if(error.code!=='EEXIST') throw error;
    if(await matches(path)) return {path,...identity};
    if(!recovery) throw new Error('产物路径已存在且内容不同，未覆盖原文件。');
    // Keep the original or any manually placed file. This name is stable if
    // the browser re-download completes before the SQLite update can commit.
    const ext=extname(path);
    const base=join(dirname(path),basename(path,ext)+'.recovered-'+identity.sha256.slice(0,16));
    for(let i=0;i<100;i++) {
      const candidate=base+(i?'-'+i:'')+ext;
      try { await link(tmp,candidate); }
      catch(conflict) {
        if(conflict.code!=='EEXIST') throw conflict;
        if(!await matches(candidate)) continue;
      }
      return {path:candidate,...identity};
    }
    throw new Error('补下载路径均已占用，未覆盖任何文件。');
  }
  return {path,...identity};
}
