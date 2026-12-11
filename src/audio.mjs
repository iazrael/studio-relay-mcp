// Structural validation of the formats produced by the Studio audio players.
// This checks complete frames/chunks, not decoded sound or semantic fidelity.
function validWave(b) {
  if (b.length < 44 || b.toString('ascii',0,4) !== 'RIFF' || b.toString('ascii',8,12) !== 'WAVE') return false;
  const end=b.readUInt32LE(4)+8;
  if (end !== b.length) return false;
  let fmt, data=0, at=12;
  for (;at+8<=end;) {
    const id=b.toString('ascii',at,at+4), n=b.readUInt32LE(at+4);
    const start=at+8, next=start+n+(n%2);
    if (next>end) return false;
    if (id==='fmt ') {
      if (fmt || n<16) return false;
      let format=b.readUInt16LE(start);
      const channels=b.readUInt16LE(start+2), rate=b.readUInt32LE(start+4);
      const bytesPerSecond=b.readUInt32LE(start+8), alignment=b.readUInt16LE(start+12), bits=b.readUInt16LE(start+14);
      if (format===0xfffe) {
        if (n<40 || b.readUInt16LE(start+16)<22 ||
            b.subarray(start+26,start+40).toString('hex')!=='000000001000800000aa00389b71') return false;
        format=b.readUInt16LE(start+24);
      }
      if (!channels || !rate || (format===1 ? ![8,16,24,32].includes(bits) : format!==3 || ![32,64].includes(bits))
          || alignment!==channels*bits/8 || bytesPerSecond!==rate*alignment) return false;
      fmt={alignment};
    } else if (id==='data') {
      if (!fmt || n===0 || n%fmt.alignment!==0) return false;
      data+=n;
    }
    at=next;
  }
  return at===end && !!fmt && data>0;
}

const high=[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
const low=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
function validMp3(b) {
  let at=0, end=b.length;
  if (b.toString('ascii',0,3)==='ID3') {
    if (b.length<10 || ![2,3,4].includes(b[3]) || !b.subarray(6,10).every(n=>n<128)) return false;
    at=10+(b[6]<<21)+(b[7]<<14)+(b[8]<<7)+b[9];
    if (b[3]===4 && (b[5]&16)) {
      if (b.toString('ascii',at,at+3)!=='3DI') return false;
      at+=10;
    }
  }
  if (end>=128 && b.toString('ascii',end-128,end-125)==='TAG') end-=128;
  let frames=0, previous;
  while (at+4<=end) {
    const version=(b[at+1]>>3)&3, sampleIndex=(b[at+2]>>2)&3;
    const bitIndex=b[at+2]>>4, pad=(b[at+2]>>1)&1;
    if (b[at]!==255 || (b[at+1]&230)!==226 || version===1 || sampleIndex===3 || bitIndex===0 || bitIndex===15) return false;
    const clock=version*4+sampleIndex;
    if (frames && clock!==previous) return false;
    const rate=[44100,48000,32000][sampleIndex]/(version===3?1:version===2?2:4);
    const bitrate=(version===3?high:low)[bitIndex];
    const size=Math.floor((version===3?144000:72000)*bitrate/rate)+pad;
    const side=version===3 ? ((b[at+3]>>6)===3?17:32) : ((b[at+3]>>6)===3?9:17);
    if (size<=4+side+((b[at+1]&1)?0:2) || at+size>end) return false;
    at+=size;
    previous=clock;
    frames++;
  }
  return frames>=2 && at===end;
}

export function audioFormat(bytes) {
  if (validWave(bytes)) return 'wav';
  if (validMp3(bytes)) return 'mp3';
  throw new Error('文件不是可识别的 WAV 或 MP3，或音频数据不完整。');
}
