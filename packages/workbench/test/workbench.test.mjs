import {createWorkbench as productionWorkbench} from '../backend/workbench.mjs';
// 工作台素材服务（tools/workbench.mjs）的临时目录验证：项目与素材列表、编号播放、
// 单段 Range/416、Host 与跨域限制、断盘 503、静态白名单。契约见 docs/实施/制作工作台.md 第一批 A。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {decodeAssetId, parseRange} from '../backend/workbench.mjs';
import {createWorkbench} from './workbench-fixture.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

const ISSUE10 = '第10期-测试十';
const ISSUE02 = '第02期-测试二';
const MEDIA16 = Buffer.from('0123456789ABCDEF'); // 16 字节，方便 Range 断言
const MP4_ID = Buffer.from(`${ISSUE10}/制作/assets/a.mp4`, 'utf8').toString('base64url');

async function makeWorkspace(base) {
  const projects = join(base, 'projects');
  const web = join(base, 'web');
  const outside = join(base, 'outside');
  await mkdir(web, { recursive: true });
  await mkdir(join(projects, ISSUE10, '制作/assets'), { recursive: true });
  await mkdir(join(projects, ISSUE10, '制作/renders/preview-1'), { recursive: true });
  await mkdir(join(projects, ISSUE10, '发布/母版'), { recursive: true });
  await mkdir(join(projects, ISSUE02, '制作'), { recursive: true });
  await mkdir(join(projects, '角色库/x'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(projects, ISSUE10, '制作/assets/a.mp4'), MEDIA16);
  await writeFile(join(projects, ISSUE10, '制作/assets/pic.png'), Buffer.from('<png>'));
  await writeFile(join(projects, ISSUE10, '制作/assets/voice.wav'), Buffer.from('RIFF'));
  await writeFile(join(projects, ISSUE10, '制作/renders/preview-1/film.mp4'), Buffer.from('render'));
  await writeFile(join(projects, ISSUE10, '发布/母版/final.mp4'), Buffer.from('master'));
  await writeFile(join(projects, ISSUE10, '制作/production.json'), '{}');
  await writeFile(join(projects, ISSUE10, '制作/assets/.hidden.png'), 'x');
  await writeFile(join(outside, 'linked.png'), 'linked');
  await symlink(join(outside, 'linked.png'), join(projects, ISSUE10, '制作/assets/link.png'));
  await writeFile(join(outside, 'inner.mp4'), 'x');
  await symlink(outside, join(projects, '第04期-链接期')); // 整期是链接：不收录
  await writeFile(join(projects, '角色库/x/face.png'), 'x');
  await writeFile(join(projects, '.DS_Store'), 'x');
  await writeFile(join(projects, ISSUE02, '制作/notes.md'), 'x');
  await writeFile(join(web, 'index.html'), '<!doctype html>工作台');
  await writeFile(join(web, 'app.js'), 'console.log(1)');
  await writeFile(join(web, 'style.css'), 'body{}');
  return { projects, web };
}

async function withServer(projectsRoot, webRoot, run) {
  const workbench = createWorkbench({ projectsRoot, staticDir: webRoot, port: 0, host: '127.0.0.1' });
  await workbench.start();
  const origin = `http://127.0.0.1:${workbench.server.address().port}`;
  try {
    return await run(origin, workbench);
  } finally {
    await workbench.close();
  }
}

const rawRequest = (originPort, path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: originPort, path, method, headers }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end();
});

const assetsUrl = (origin, id) => `${origin}/api/projects/${encodeURIComponent(id)}/assets`;

test('默认契约：127.0.0.1:6888，端口可用 STUDIO_WORKBENCH_PORT 覆盖，根指向 workspaces/ 与 frontend/dist', () => {
  const workbench = productionWorkbench({});
  assert.equal(workbench.host, '127.0.0.1');
  assert.equal(workbench.port, 6888);
  assert.equal(workbench.root, join(PACKAGE_ROOT, '../..', 'workspaces'));
  assert.equal(workbench.webDir, join(PACKAGE_ROOT, 'frontend/dist'));
  const prev = process.env.STUDIO_WORKBENCH_PORT;
  try {
    process.env.STUDIO_WORKBENCH_PORT = '7000';
    assert.equal(createWorkbench({}).port, 7000);
    process.env.STUDIO_WORKBENCH_PORT = 'not-a-port';
    assert.equal(createWorkbench({}).port, 6888);
    process.env.STUDIO_WORKBENCH_PORT = '';
    assert.equal(createWorkbench({}).port, 6888);
  } finally {
    if (prev === undefined) delete process.env.STUDIO_WORKBENCH_PORT;
    else process.env.STUDIO_WORKBENCH_PORT = prev;
  }
});

test('项目列表：只含第NN期真实目录并按期数倒序', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-projects-'));
  const { projects, web } = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const res = await fetch(`${origin}/api/projects`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.projects.map(project => project.id), [ISSUE10, ISSUE02]);
    for (const project of body.projects) {
      assert.deepEqual(Object.keys(project).sort(), ['id', 'name']);
      assert.equal(project.name, project.id);
    }
  });
  await rm(base, { recursive: true, force: true });
});

test('素材列表：递归收录常用媒体，跳过隐藏项、符号链接与非媒体', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-assets-'));
  const { projects, web } = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const res = await fetch(assetsUrl(origin, ISSUE10));
    assert.equal(res.status, 200);
    const { assets } = await res.json();
    const paths = assets.map(asset => asset.path);
    // path 相对当期：不带期数前缀；只按收录规则出现的路径，且与 path 排序一致
    assert.deepEqual(paths, [...paths].sort());
    assert.ok(paths.every(path => !path.startsWith(ISSUE10)));
    assert.deepEqual(paths.filter(path => path.includes('assets')), [
      '制作/assets/a.mp4',
      '制作/assets/pic.png',
      '制作/assets/voice.wav',
    ]);
    assert.ok(paths.includes('制作/renders/preview-1/film.mp4'));
    assert.ok(paths.includes('发布/母版/final.mp4'));
    for (const path of paths) {
      assert.ok(!path.includes('.DS_Store') && !path.endsWith('production.json'), path);
    }
    // 输出用 path 前缀识别（契约口径）
    assert.equal(paths.filter(path => path.startsWith('制作/renders/') || path.startsWith('发布/')).length, 2);
    const kinds = Object.fromEntries(assets.map(asset => [asset.kind, asset.kind]));
    assert.deepEqual(kinds, { image: 'image', video: 'video', audio: 'audio' });
    const byPath = Object.fromEntries(assets.map(asset => [asset.path, asset]));
    assert.equal(byPath['制作/assets/a.mp4'].bytes, MEDIA16.length);
    assert.equal(byPath['制作/assets/a.mp4'].name, 'a.mp4');
    // 编号 URL 安全、可逆（内部定位仍带期数），且 url 就是本服务媒体路径
    for (const asset of assets) {
      assert.match(asset.id, /^[A-Za-z0-9_-]+$/);
      assert.deepEqual(Object.keys(asset).sort(), ['bytes', 'id', 'kind', 'name', 'path', 'taskIds', 'url']);
      assert.equal(Buffer.from(asset.id, 'base64url').toString('utf8'), `${ISSUE10}/${asset.path}`);
      assert.equal(asset.url, `/media/${asset.id}`);
    }
    const mp4 = byPath['制作/assets/a.mp4'];
    const media = await fetch(`${origin}${mp4.url}`);
    assert.equal(media.status, 200);
    assert.equal(await media.text(), MEDIA16.toString());
    // 被链接顶替的整期与角色库均不可访问
    const linked = await fetch(assetsUrl(origin, '第04期-链接期'));
    assert.equal(linked.status, 404);
    const empty = await fetch(assetsUrl(origin, ISSUE02));
    assert.deepEqual(await empty.json(), { assets: [] });
  });
  await rm(base, { recursive: true, force: true });
});

test('媒体播放：200、HEAD、单段 Range 与 416', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-range-'));
  const { projects, web } = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const url = `${origin}/media/${MP4_ID}`;
    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('content-length'), '16');
    const head = await rawRequest(new URL(origin).port, `/media/${MP4_ID}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], '16');
    assert.equal(head.body.length, 0);
    const cases = [
      ['bytes=0-4', 206, 'bytes 0-4/16', '01234'],
      ['bytes=12-', 206, 'bytes 12-15/16', 'CDEF'],
      ['bytes=-4', 206, 'bytes 12-15/16', 'CDEF'],
      ['bytes=0-99', 206, 'bytes 0-15/16', MEDIA16.toString()],
      ['bytes=abc', 200, null, MEDIA16.toString()],
      ['bytes=0-1,3-4', 200, null, MEDIA16.toString()],
      ['bytes=-', 200, null, MEDIA16.toString()],
    ];
    for (const [range, status, contentRange, text] of cases) {
      const res = await fetch(url, { headers: { Range: range } });
      assert.equal(res.status, status, range);
      assert.equal(res.headers.get('content-range'), contentRange, range);
      assert.equal(await res.text(), text, range);
    }
    for (const range of ['bytes=16-', 'bytes=-0', 'bytes=5-2']) {
      const res = await fetch(url, { headers: { Range: range } });
      assert.equal(res.status, 416, range);
      assert.equal(res.headers.get('content-range'), 'bytes */16');
      const body = await res.json();
      assert.match(body.error, /范围/);
    }
  });
  await rm(base, { recursive: true, force: true });
});

test('未知编号与路径越界：一律 404 中文错误', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-unknown-'));
  const { projects, web } = await makeWorkspace(base);
  const bad = rel => `/media/${Buffer.from(rel, 'utf8').toString('base64url')}`;
  await withServer(projects, web, async origin => {
    const unknown = await fetch(`${origin}/media/${Buffer.from('01020304', 'hex').toString('base64url')}`);
    assert.equal(unknown.status, 404);
    assert.match((await unknown.json()).error, /素材/);
    for (const rel of [
      `${ISSUE10}/制作/assets/nope.mp4`,       // 规则合规但文件不存在
      `${ISSUE10}/制作/assets/.hidden.png`,    // 隐藏项未收录
      `${ISSUE10}/制作/assets/link.png`,       // 符号链接未收录
      '品牌/logo.png',                          // 非期数目录
      '../outside/linked.png',                  // 目录穿越
      `${ISSUE10}/../../etc/passwd.png`,        // 多级穿越
      `${ISSUE10}/production.json`,             // 非媒体
    ]) {
      const res = await fetch(origin + bad(rel));
      assert.equal(res.status, 404, rel);
      assert.match((await res.json()).error, /素材/, rel);
    }
    const noProject = await fetch(assetsUrl(origin, '第99期-不存在'));
    assert.equal(noProject.status, 404);
    assert.match((await noProject.json()).error, /项目/);
    const badEncode = await fetch(`${origin}/api/projects/%E7%AC/assets`);
    assert.equal(badEncode.status, 400);
    const noPath = await fetch(`${origin}/nope`);
    assert.equal(noPath.status, 404);
    assert.equal(noPath.headers.get('content-type'), 'application/json; charset=utf-8');
  });
  await rm(base, { recursive: true, force: true });
});

test('限制本机 Host 并拒绝跨域 Origin', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-host-'));
  const { projects, web } = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const port = new URL(origin).port;
    const foreignHost = await rawRequest(port, '/api/projects', { headers: { Host: 'evil.example:1234' } });
    assert.equal(foreignHost.status, 403);
    assert.match(JSON.parse(foreignHost.body).error, /本机/);
    const foreignOrigin = await rawRequest(port, '/api/projects', {
      headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example:80' },
    });
    assert.equal(foreignOrigin.status, 403);
    assert.match(JSON.parse(foreignOrigin.body).error, /跨域/);
    const sameOrigin = await rawRequest(port, '/api/projects', {
      headers: { Host: `127.0.0.1:${port}`, Origin: origin },
    });
    assert.equal(sameOrigin.status, 200);
    const localhost = await rawRequest(port, '/api/projects', { headers: { Host: `localhost:${port}` } });
    assert.equal(localhost.status, 200);
  });
  await rm(base, { recursive: true, force: true });
});

test('断盘：根链接悬空时接口与媒体都返回 503 提示重连', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-offline-'));
  const volume = join(base, 'volume');
  const projects = join(base, 'projects'); // 链接到可拔掉的临时卷
  const web = join(base, 'web');
  await mkdir(join(volume, '第01期-断盘/制作'), { recursive: true });
  await writeFile(join(volume, '第01期-断盘/制作/a.mp4'), 'abc');
  await mkdir(web, { recursive: true });
  await symlink(volume, projects);
  await withServer(projects, web, async origin => {
    const before = await fetch(`${origin}/api/projects`);
    assert.equal(before.status, 200);
    const assets = await (await fetch(assetsUrl(origin, '第01期-断盘'))).json();
    const mediaId = assets.assets[0].id;
    assert.equal((await fetch(`${origin}/media/${mediaId}`)).status, 200);
    await rm(volume, { recursive: true, force: true }); // 模拟拔盘
    const after = await fetch(`${origin}/api/projects`);
    assert.equal(after.status, 503);
    assert.match((await after.json()).error, /外接盘|重新连接/);
    const offlineAssets = await fetch(assetsUrl(origin, '第01期-断盘'));
    assert.equal(offlineAssets.status, 503);
    const offlineMedia = await fetch(`${origin}/media/${mediaId}`);
    assert.equal(offlineMedia.status, 503);
    assert.match((await offlineMedia.json()).error, /外接盘|重新连接/);
  });
  await rm(base, { recursive: true, force: true });
});

test('静态文件：仅限约定三件，方法与路径错误返回 JSON', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-static-'));
  const { projects, web } = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const page = await fetch(`${origin}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(await page.text(), '<!doctype html>工作台');
    for (const [path, type, body] of [['/index.html', 'text/html; charset=utf-8', '<!doctype html>工作台'],
      ['/app.js', 'text/javascript; charset=utf-8', 'console.log(1)'],
      ['/style.css', 'text/css; charset=utf-8', 'body{}']]) {
      const res = await fetch(origin + path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), type, path);
      assert.equal(await res.text(), body, path);
    }
    const leaked = await fetch(`${origin}/package.json`);
    assert.equal(leaked.status, 404);
    const head = await rawRequest(new URL(origin).port, '/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    const postApi = await rawRequest(new URL(origin).port, '/api/projects', { method: 'DELETE' });
    assert.equal(postApi.status, 405);
    assert.equal(postApi.headers.allow, 'GET, POST');
    const deleteMedia = await rawRequest(new URL(origin).port, `/media/${MP4_ID}`, { method: 'DELETE' });
    assert.equal(deleteMedia.status, 405);
    assert.equal(deleteMedia.headers.allow, 'GET, HEAD');
    const putUnknown = await rawRequest(new URL(origin).port, '/nope', { method: 'PUT' });
    assert.equal(putUnknown.status, 404);
    const postPage = await rawRequest(new URL(origin).port, '/', { method: 'POST' });
    assert.equal(postPage.status, 405);
    assert.equal(postPage.headers.allow, 'GET, HEAD');
  });
  await rm(base, { recursive: true, force: true });
});

test('纯函数：Range 边界与编号解码口径', () => {
  assert.deepEqual(parseRange('bytes=0-15', 16), { start: 0, end: 15 });
  assert.deepEqual(parseRange('bytes=-16', 16), { start: 0, end: 15 });
  assert.deepEqual(parseRange('bytes=-99', 16), { start: 0, end: 15 });
  assert.deepEqual(parseRange(' bytes=2-3 ', 16), { start: 2, end: 3 });
  assert.equal(parseRange('bytes=', 16), null);
  assert.equal(parseRange('bytes=0-4,6-7', 16), null);
  for (const header of ['bytes=-0', 'bytes=16-', 'bytes=5-2']) {
    assert.deepEqual(parseRange(header, 16), { invalid: true });
  }
  assert.deepEqual(parseRange('bytes=0-', 16), { start: 0, end: 15 });
  assert.deepEqual(parseRange('bytes=0-', 0), { invalid: true });
  const decode = rel => decodeAssetId(Buffer.from(rel, 'utf8').toString('base64url'));
  assert.equal(decode(`${ISSUE10}/制作/assets/a.mp4`)?.mime, 'video/mp4');
  assert.deepEqual(decode(`${ISSUE10}/制作/assets/pic.png`).parts.length, 4);
  for (const rel of [
    '../outside/linked.png', '/abs.png', 'a//b.png', '品牌/logo.png',
    `${ISSUE10}/notes.md`, `${ISSUE10}/.hidden.png`, `${ISSUE10}/ok.mp4/`, 'bad id',
  ]) {
    assert.equal(decode(rel), null, rel);
  }
  assert.equal(decodeAssetId('aGkh'), null);
});

test('局域网入口只接受同源请求，本机入口仍独立校验 Host', async t => {
  const {networkInterfaces} = await import('node:os');
  const address = Object.values(networkInterfaces()).flat().find(i =>
    i.family === 'IPv4' && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))?.address;
  if (!address) return t.skip('无私网 IPv4');
  const root = await mkdtemp(join(tmpdir(), 'wb-lan-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const wb = createWorkbench({port:0, projectsRoot:root, lanAddress:address});
  await wb.start();
  t.after(() => wb.close());
  const port = wb.server.address().port;
  const origin = 'http://' + address + ':' + port;
  assert.equal((await fetch(origin + '/browser.mjs', {headers:{origin}})).status, 200);
  assert.equal((await fetch(origin + '/', {headers:{origin:'http://localhost:' + port}})).status, 403);
  for (const [host, header] of [[address,'localhost'],['127.0.0.1',address]]) {
    const status = await new Promise((resolve,reject) => {
      request({host,port,headers:{host:header + ':' + port}}, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error',reject).end();
    });
    assert.equal(status,403);
  }
});

test('Tailscale 只接受绑定的同账号 iOS 设备，地址或设备变化即拒绝', async () => {
  const {tailnetPair,allowTailnet} = await import('../backend/workbench-tailnet.mjs');
  const phone = {ID:'phone',OS:'iOS',UserID:1,TailscaleIPs:['100.64.0.2']};
  const status = {BackendState:'Running',Self:{UserID:1,TailscaleIPs:['100.64.0.1']},Peer:{phone}};
  const pair = {...tailnetPair(status, 'phone'),deviceId:'phone'};
  const socket = {localAddress:pair.local,remoteAddress:pair.remote};
  assert.equal(await allowTailnet(socket,pair,async()=>status),true);
  assert.equal(await allowTailnet({...socket,remoteAddress:'100.64.0.3'},pair,async()=>status),false);
  for (const change of [{UserID:2},{OS:'linux'},{Expired:true},{ID:'other'},{TailscaleIPs:['192.168.1.1']}]) {
    assert.throws(()=>tailnetPair({...status,Peer:{phone:{...phone,...change}}},'phone'));
  }
  phone.TailscaleIPs=['100.64.0.4'];
  assert.equal(await allowTailnet(socket,pair,async()=>status),false);
});

test('独立 Tailscale 入口验证设备、同源、只读与远程页面标记',async t=>{
  const {Server}=await import('node:http');
  const local='100.64.0.1', remote='100.64.0.2';
  const status={BackendState:'Running',Self:{UserID:1,TailscaleIPs:[local]},
    Peer:{phone:{ID:'phone',OS:'iOS',UserID:1,TailscaleIPs:[remote]}}};
  let listener, peer=remote;
  const listen=Server.prototype.listen;
  // Route only the synthetic interface to a second ephemeral loopback listener.
  t.mock.method(Server.prototype,'listen',function(options,...args){
    if(options?.host!==local)return listen.call(this,options,...args);
    listener=this;
    this.prependListener('connection',socket=>Object.defineProperties(socket,{
      localAddress:{value:local},remoteAddress:{value:peer},
    }));
    return listen.call(this,{...options,port:0,host:'127.0.0.1'},...args);
  });
  const saved=process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE='0';
  const wb=createWorkbench({port:0,iosId:'phone',tailnetStatus:async()=>status});
  if(saved===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;
  else process.env.STUDIO_WORKBENCH_WRITE=saved;
  await wb.start();
  t.after(()=>wb.close());
  const port=listener.address().port, host=local+':'+port;
  const get=(headers={},method='GET',path='/')=>new Promise((resolve,reject)=>{
    request({host:'127.0.0.1',port,method,path,agent:false,headers:{host,...headers}},res=>{
      let data='';
      res.on('data',chunk=>data+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,data}));
    }).on('error',reject).end();
  });
  assert.match((await get()).data,/light-preview/);
  assert.doesNotMatch(await (await fetch('http://127.0.0.1:'+wb.server.address().port)).text(),/light-preview/);
  assert.equal((await get({host:'localhost:'+port})).status,403);
  assert.equal((await get({origin:'http://localhost:'+port})).status,403);
  const denied=await get({origin:'http://'+host},'POST','/api/projects');
  assert.equal(denied.status,403);
  assert.match(denied.data,/只读/);
  peer='100.64.0.3';
  assert.equal((await get()).status,403);
});

test('生产 SPA：已知路由共用应用入口；API/媒体/未知页面不回退；只公开构建静态资源',async t=>{
  const base=await mkdtemp(join(tmpdir(),'wb-spa-http-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const dist=join(base,'dist');
  await mkdir(join(dist,'assets'),{recursive:true});
  await mkdir(join(base,'workspaces'),{recursive:true});
  await writeFile(join(dist,'index.html'),'<!doctype html><html lang="zh-CN"><head></head><body><div id="root"></div><script type="module" src="/assets/main-123.js"></script></body></html>');
  await writeFile(join(dist,'assets/main-123.js'),'console.log(1)');
  await writeFile(join(base,'private.txt'),'not public');
  await symlink(join(base,'private.txt'),join(dist,'assets/private.js'));
  const app=productionWorkbench({port:0,workspacesRoot:join(base,'workspaces'),staticDir:dist,mcp:{call:async()=>{throw Error('fixture');}}});
  await app.start();t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  for(const path of ['/','/index.html','/storyboard.html','/tasks.html','/ai.html','/projects','/editor','/tasks','/ai']){
    const response=await fetch(origin+path);
    assert.equal(response.status,200,path);
    assert.match(await response.text(),/workspace-registry.*workbench-build|workbench-build.*workspace-registry/);
    assert.equal(response.headers.get('cache-control'),'no-cache');
  }
  const asset=await fetch(origin+'/assets/main-123.js');
  assert.equal(asset.status,200);
  assert.match(asset.headers.get('content-type'),/javascript/);
  assert.match(asset.headers.get('cache-control'),/immutable/);
  assert.equal(await asset.text(),'console.log(1)');
  for(const path of ['/random','/assets/missing.js','/app.js','/assets/private.js','/tools/workbench-storyboard.mjs','/api/unknown?workspace=missing','/media/unknown?workspace=missing']){
    const response=await fetch(origin+path);
    assert.notEqual(response.status,200,path);
    assert.match(response.headers.get('content-type'),/application\/json/);
  }
  const head=await fetch(origin+'/editor',{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(await head.text(),'');
  const method=await fetch(origin+'/editor',{method:'POST'});
  assert.equal(method.status,405);assert.equal(method.headers.get('allow'),'GET, HEAD');
});
