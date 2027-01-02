// Optional shared-workbench login. All accounts have the same existing workspace
// permissions; this does not replace the listener's network/origin restrictions.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

const cookieName='studio_workbench_session';
const lifetime=7*24*60*60*1000;
const pages=new Set(['/','/index.html','/tasks.html','/storyboard.html','/ai.html','/projects','/editor','/tasks','/ai']);
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function localPage(value){
  if(typeof value!=='string'||value.length>4096||!value.startsWith('/')||value.startsWith('//')||value.includes('\\'))return '/';
  try {const url=new URL(value,'http://localhost');return url.origin==='http://localhost'&&pages.has(url.pathname)?url.pathname+url.search+url.hash:'/';}
  catch{return '/';}
}
function redirect(res,path){res.writeHead(303,{Location:path,'Cache-Control':'no-store'});res.end();}
function loginPage(res,next,error='',status=200,head=false){
  const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>登录 · 制作工作台</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f1f4f8;color:#172033;font:16px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;min-height:100dvh;display:grid;place-items:center;padding:24px}main{background:white;border:1px solid #dce2ea;border-radius:20px;width:min(100%,380px);padding:30px;box-shadow:0 16px 48px #1720330e}header{display:flex;align-items:center;gap:12px;margin-bottom:26px}.mark{background:#224b83;color:white;border-radius:12px;width:44px;height:44px;display:grid;place-items:center;font-size:24px}h1{font-size:22px;margin:0}label{display:block;font-size:14px;font-weight:600;margin:16px 0 7px}input,button{font:inherit;width:100%;min-height:48px;border-radius:10px}input{border:1px solid #cbd5e1;padding:0 12px;color:inherit}input:focus{outline:2px solid #397bcc;outline-offset:2px}button{border:0;background:#245eb0;color:white;font-weight:600;margin-top:24px;cursor:pointer}button:focus-visible{outline:3px solid #397bcc;outline-offset:3px}p{color:#586577;font-size:14px;margin:4px 0 0}.error{color:#b42318;margin-top:14px} @media(max-width:360px){main{padding:20px}body{padding:16px}}
  </style></head><body><main><header><span class="mark" aria-hidden="true">▣</span><div><h1>制作工作台</h1><p>登录以继续制作</p></div></header><form method="post" action="/auth/login"><input type="hidden" name="next" value="${escape(next)}"><label for="username">账号</label><input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="80"><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="512">${error?`<p class="error" role="alert">${escape(error)}</p>`:''}<button type="submit">登录</button></form></main></body></html>`;
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Referrer-Policy':'origin','X-Content-Type-Options':'nosniff'});
  res.end(head?undefined:html);
}
function token(req){
  const values=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));
  const value=values.length===1?values[0].slice(cookieName.length+1):'';
  return /^[a-f0-9]{64}$/.test(value)?value:null;
}
function setCookie(res,value,seconds){
  // Workbench currently runs on literal HTTP loopback/LAN/Tailnet. Do not
  // pretend Secure is usable on those endpoints; never expose this to WAN.
  res.setHeader('Set-Cookie',`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}`);
}
async function form(req){
  if(!/^application\/x-www-form-urlencoded(?:;.*)?$/i.test(req.headers['content-type']||''))return null;
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>4096)return null;chunks.push(chunk);}
  const fields=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  if(['username','password','next'].some(k=>fields.getAll(k).length!==1))return null;
  return fields;
}
export function createWorkbenchAuth(raw){
  if(raw===undefined)return null;
  let config;
  try{config=JSON.parse(raw);}catch{throw Error('STUDIO_WORKBENCH_USERS 必须为非空 JSON 账号密码对象。');}
  const entries=config&&typeof config==='object'&&!Array.isArray(config)?Object.entries(config):[];
  if(!entries.length||entries.length>100||entries.some(([name,pw])=>!name.trim()||name.length>80||typeof pw!=='string'||pw.length<8||pw.length>512))
    throw Error('STUDIO_WORKBENCH_USERS 需要 1–100 个账号，密码至少 8 字符。');
  const key=randomBytes(32);
  const digest=pw=>createHmac('sha256',key).update(pw).digest();
  const users=new Map(entries.map(([name,pw])=>[name,digest(pw)]));
  const dummy=randomBytes(32);
  const sessions=new Map(),attempts=new Map();
  function drop(id){
    const session=sessions.get(id);if(!session)return;
    sessions.delete(id);clearTimeout(session.timer);
    for(const stream of session.streams)stream.end();
  }
  function current(req){
    const id=token(req),session=sessions.get(id);
    if(session&&session.expires<=Date.now()){drop(id);return null;}
    return session??null;
  }
  function trackEvent(req,res){
    const session=current(req);
    if(!session)return false;
    session.streams.add(res);res.once('close',()=>session.streams.delete(res));return true;
  }
  return {trackEvent,close(){for(const id of sessions.keys())drop(id);},async handle(req,res,url){
    const {pathname}=url,session=current(req);
    res.setHeader('Cache-Control','no-store');
    const sameOrigin=req.headers.origin===`http://${req.headers.host}`;
    if(pathname==='/auth/login'){
      if(req.method==='GET'||req.method==='HEAD'){
        if(session)return redirect(res,localPage(url.searchParams.get('next')));
        return loginPage(res,localPage(url.searchParams.get('next')),'',200,req.method==='HEAD');
      }
      if(req.method!=='POST'||!sameOrigin){res.writeHead(403);return res.end();}
      const fields=await form(req);
      if(!fields)return loginPage(res,'/','请求无效，请重试。',400);
      const now=Date.now(),ip=req.socket.remoteAddress,next=localPage(fields.get('next'));
      for(const [addr,attempt] of attempts)if(attempt.until<=now)attempts.delete(addr);
      const count=attempts.get(ip)||{n:0,until:now+60_000};
      if(count.n>=10||(!attempts.has(ip)&&attempts.size>=512)){
        res.setHeader('Retry-After','60');return loginPage(res,next,'尝试次数过多，请稍后重试。',429);
      }
      count.n++;attempts.set(ip,count);
      const user=users.get(fields.get('username')),pw=fields.get('password');
      const equal=timingSafeEqual(user||dummy,digest(pw));
      if(!user||!equal)return loginPage(res,next,'账号或密码不正确。',401);
      attempts.delete(ip);
      if(sessions.size>=512)return loginPage(res,next,'登录会话已满，请退出闲置设备或稍后重试。',503);
      drop(token(req));
      const id=randomBytes(32).toString('hex');
      const timer=setTimeout(()=>drop(id),lifetime);timer.unref();
      sessions.set(id,{playbackOwner:randomBytes(12).toString('hex'),expires:now+lifetime,timer,streams:new Set()});
      setCookie(res,id,lifetime/1000);return redirect(res,next);
    }
    if(pathname==='/auth/logout'){
      if(req.method!=='POST'||!sameOrigin){res.writeHead(403);return res.end();}
      drop(token(req));setCookie(res,'',0);return redirect(res,'/auth/login');
    }
    if(!session){
      if((req.method==='GET'||req.method==='HEAD')&&pages.has(pathname))
        return redirect(res,'/auth/login?next='+encodeURIComponent(localPage(url.pathname+url.search)));
      res.writeHead(401,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify({error:'请先登录或重新登录。',code:'LOGIN_REQUIRED'}));
    }
    res.playbackOwner=session.playbackOwner; // Ephemeral partition key; not a credential or exported identity.
    return false;
  }};
}
