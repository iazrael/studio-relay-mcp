import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { acquire } from '../src/store.mjs';
import { config, png } from './fixture.mjs';
import { launchDouble } from './double.mjs';

const drawConfig = {
  ...config,
  draw: {
    ...config.draw,
    temporaryChat: true,
    blocker: 'mat-dialog-container',
    attachmentRemove: '.attachment-remove',
  },
};

function patchLocator(loc, overrides) {
  return Object.assign(loc, overrides);
}

function dialogLocator(getDialogs, selector) {
  const matchList = () => {
    const dialogs = getDialogs();
    if (selector === 'mat-dialog-container' || selector === '[role="dialog"]') return dialogs;
    const textMatch = selector.match(/^(?:mat-dialog-container|\[role="dialog"\](?::not\(mat-dialog-container\))?):has-text\("([^"]+)"\)$/);
    if (textMatch) return dialogs.filter(d => d.text.includes(textMatch[1]));
    return [];
  };
  const make = (read) => ({
    filter(pred) {
      if (!pred?.hasText) return make(read);
      const { hasText } = pred;
      return make(() => read().filter(d => typeof hasText === 'string' ? d.text.includes(hasText) : hasText.test(d.text)));
    },
    first() { return make(() => read().slice(0, 1)); },
    count() { return read().length; },
    async waitFor({ state } = {}) {
      if (state === 'hidden' ? read().length : !read().length) throw new Error('dialog waitFor mismatch');
    },
    locator(childSelector) {
      const btnMatch = childSelector.match(/^button:text-is\("([^"]+)"\)$/);
      return make(() => read().flatMap(d => {
        if (btnMatch) return d.buttons.filter(b => b.label === btnMatch[1]);
        if (childSelector === 'button[aria-label="Close"]') return d.buttons.filter(b => b.ariaLabel === 'Close');
        return [];
      }));
    },
    async hover() { for (const item of read()) item.onHover?.(); },
    async click() {
      const item = read()[0];
      if (!item) throw new Error('missing button');
      return item.click();
    },
  });
  return make(matchList);
}

async function setupHarness(t, cfg = drawConfig) {
  const home = await mkdtemp(join(tmpdir(), 'relay-resilience-'));
  await mkdir(join(home, 'inputs'), { recursive: true });
  await writeFile(join(home, 'inputs', 'ref.png'), Buffer.from(png, 'base64'));
  const browser = await launchDouble(home);
  const queue = new JobQueue(home, cfg, async () => browser);
  t.after(async () => { await queue.close(); await rm(home, { recursive: true, force: true }); });
  const runDraw = async (id, extra = {}) => {
    queue.submit('draw', { request_id: id, session: 's-' + id, prompt: 'draw ' + id, ...extra });
    await queue.worker;
    return queue.status(id);
  };
  return { home, browser, queue, runDraw, db: queue.db };
}

test('页面慢渲染超过 7s 仍等待就绪；超时则透出具体未就绪控件并自动回收空白页', async t => {
  const { browser, runDraw, db } = await setupHarness(t);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const create = browser.newPage;

  // 场景 1：SPA 前 9s 未挂载 #model/#prompt，第 10s 就绪后成功提交（不触发原 7s 硬超时）
  let polls = 0;
  browser.newPage = () => {
    const page = create();
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [], selector);
      if (['#model', '#prompt', '#run'].includes(selector)) {
        const base = locate(selector);
        return patchLocator(base, {
          count() {
            if (selector === '#model') {
              polls++;
              if (polls <= 2) now += 4500;
            }
            return now >= 9000 ? base.read().length : 0;
          },
        });
      }
      return locate(selector);
    };
    return page;
  };
  const ok = await runDraw('slow-ok');
  assert.equal(ok.status, 'complete', ok.error);

  // 场景 2：超过 25s 仍缺 #model，明确报出模型选择器未就绪，且空白候选页被自动回收
  browser.newPage = () => {
    const page = create();
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [], selector);
      if (selector === '#model') {
        return patchLocator(locate(selector), {
          count() { now += 13000; return 0; },
        });
      }
      return locate(selector);
    };
    return page;
  };
  now = 0;
  const timeout = await runDraw('slow-timeout');
  assert.equal(timeout.status, 'blocked');
  assert.match(timeout.error, /打开网页：页面加载超时（45s）：模型选择器未就绪/);
  assert.deepEqual(db.tabs().map(t => t.job_id), ['slow-ok']);
  assert.equal(browser.pages().length, 1);
});

test('自动鼠标点击关闭 Welcome 与 Drive 弹窗（含参考图上传后弹出），不留脏页', async t => {
  const { browser, runDraw } = await setupHarness(t);
  const create = browser.newPage;
  const events = [];

  browser.newPage = () => {
    const page = create();
    let dialogs = [
      {
        text: 'Welcome to AI Studio',
        buttons: [{
          label: 'Continue',
          onHover: () => events.push('hover:welcome'),
          click: () => {
            events.push('click:welcome');
            dialogs = [{
              text: 'Save your conversations in Google Drive',
              buttons: [{
                label: 'Cancel and use Temporary chat',
                onHover: () => events.push('hover:drive'),
                click: () => { events.push('click:drive'); dialogs = []; },
              }],
            }];
          },
        }],
      },
    ];
    let uploadedTriggered = false;
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => dialogs, selector);
      if (selector === '#files') {
        const base = locate(selector);
        const origSet = base.setInputFiles.bind(base);
        return patchLocator(base, {
          async setInputFiles(files) {
            await origSet(files);
            if (!uploadedTriggered) {
              uploadedTriggered = true;
              // 模拟在参考图上传完成后才异步弹出 Welcome 弹窗
              dialogs = [{
                text: 'Welcome to AI Studio',
                buttons: [{
                  label: 'Continue',
                  onHover: () => events.push('hover:late-welcome'),
                  click: () => { events.push('click:late-welcome'); dialogs = []; },
                }],
              }];
            }
          },
        });
      }
      return locate(selector);
    };
    return page;
  };

  const res = await runDraw('welcome-pass', { references: ['ref.png'] });
  assert.equal(res.status, 'complete', res.error);
  assert.deepEqual(events, [
    'hover:welcome', 'click:welcome',
    'hover:drive', 'click:drive',
    'hover:late-welcome', 'click:late-welcome',
  ]);
});

test('具体子步骤报错与清理失败不掩盖主因，未识别弹窗不泄露原文', async t => {
  const { browser, runDraw, db } = await setupHarness(t);
  const create = browser.newPage;

  // 场景 1：上传后遇到 Terms 弹窗拦截，且移除附件按钮也失败时，同时报出主因与清理失败原因
  browser.newPage = () => {
    const page = create();
    let dialogs = [];
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => dialogs, selector);
      if (selector === '.attachment-remove') {
        return {
          filter() { return this; },
          first() { return this; },
          count() { return 1; },
          async hover() {},
          async click() { throw new Error('element intercepted by dialog'); },
        };
      }
      if (selector === '#files') {
        const base = locate(selector);
        const origSet = base.setInputFiles.bind(base);
        return patchLocator(base, {
          async setInputFiles(files) {
            await origSet(files);
            dialogs = [{ text: 'Please accept Terms of Service before continuing', buttons: [] }];
          },
        });
      }
      return locate(selector);
    };
    return page;
  };
  const terms = await runDraw('terms-blocked', { references: ['ref.png'] });
  assert.equal(terms.status, 'blocked');
  assert.match(terms.error, /准备提交：AI Studio 显示条款或隐私确认弹窗/);
  assert.match(terms.error, /且本轮草稿或附件清理失败：点击移除附件按钮失败/);
  // 留有附件脏状态且是不可自动关闭弹窗，应保留现场标记 unknown
  assert.equal(db.tabs()[0].phase, 'unknown');
  browser.pages().forEach(p => p.close());

  // 场景 2：导航超时错误清晰透出，且空白页立即自动回收，不占槽位
  browser.newPage = () => {
    const page = create();
    page.goto = () => {
      const err = new Error('page.goto: Timeout 20000ms exceeded.');
      err.name = 'TimeoutError';
      throw err;
    };
    return page;
  };
  const navErr = await runDraw('nav-timeout');
  assert.equal(navErr.status, 'blocked');
  assert.match(navErr.error, /打开网页：打开目标网页超时（20s）/);
  assert.equal(db.tabs().length, 0);

  // 场景 3：未知弹窗含敏感文字时只返回安全分类，不泄露网页原文；填写提示词超时清晰透出
  browser.newPage = () => {
    const page = create();
    let dialogs = [];
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => dialogs, selector);
      if (selector === '#prompt') {
        const base = locate(selector);
        return patchLocator(base, {
          async fill() {
            dialogs = [{ text: 'SECRET_TOKEN_XYZ_DO_NOT_LEAK', buttons: [] }];
            const err = new Error('locator.fill: Timeout 7000ms exceeded.');
            err.name = 'TimeoutError';
            throw err;
          },
        });
      }
      return locate(selector);
    };
    return page;
  };
  const fillErr = await runDraw('fill-timeout');
  assert.equal(fillErr.status, 'blocked');
  assert.match(fillErr.error, /准备提交：填写提示词超时/);
  assert.doesNotMatch(fillErr.error, /SECRET_TOKEN_XYZ_DO_NOT_LEAK/);

  // 场景 4：前置两笔空白页/仅白名单弹窗失败后全部自动回收，第三笔正常提交不撞 tab_capacity
  browser.newPage = () => {
    const page = create();
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) {
        return dialogLocator(() => [{ text: 'SECRET_UNIDENTIFIED_NOTICE', buttons: [] }], selector);
      }
      return locate(selector);
    };
    return page;
  };
  const unknownBlocker = await runDraw('unknown-blocker');
  assert.equal(unknownBlocker.status, 'blocked');
  assert.match(unknownBlocker.error, /AI Studio 显示未识别弹窗/);
  assert.doesNotMatch(unknownBlocker.error, /SECRET_UNIDENTIFIED_NOTICE/);
});

test('多次未渲染或仅含白名单弹窗的失败页自动释放槽位，后续提交不撞 tab_capacity', async t => {
  const { browser, runDraw, db } = await setupHarness(t);
  const create = browser.newPage;

  // 第 1 次：加载中只有半截空白页（无 prompt），导航后被中止
  browser.newPage = () => {
    const page = create();
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [], selector);
      if (selector === '#prompt') return patchLocator(locate(selector), { count: () => 0 });
      return locate(selector);
    };
    return page;
  };
  let now = 0;
  const origNow = Date.now;
  Date.now = () => (now += 15000);
  t.after(() => { Date.now = origNow; });
  assert.equal((await runDraw('fail-1')).status, 'blocked');
  assert.equal(db.tabs().length, 0);

  // 第 2 次：页面在 checkPage 后、verifyModel 失败时仍残留白名单 Welcome 弹窗，同样可安全回收
  Date.now = origNow;
  browser.newPage = () => {
    const page = create();
    let showLateWelcome = false;
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) {
        return dialogLocator(() => showLateWelcome ? [{ text: 'Welcome to AI Studio', buttons: [] }] : [], selector);
      }
      if (selector === '#model') {
        return patchLocator(locate(selector), {
          innerText: () => {
            showLateWelcome = true;
            return 'Wrong Model';
          },
        });
      }
      return locate(selector);
    };
    return page;
  };
  const wrongModel = await runDraw('fail-2');
  assert.equal(wrongModel.status, 'blocked');
  assert.match(wrongModel.error, /网页未显示指定模型/);
  assert.equal(db.tabs().length, 0);

  // 第 3 次恢复正常：直接成功，不出现 paused / tab_capacity
  browser.newPage = create;
  const success = await runDraw('cover-ok');
  assert.equal(success.status, 'complete', success.error);
});

test('waitForReady 等待文档 complete、模型文本水合、音频生成按钮、瞬态上下文重置与新页 networkidle 沉淀', async t => {
  const { browser, queue } = await setupHarness(t);
  const create = browser.newPage;
  const events = [];

  browser.newPage = () => {
    const page = create();
    let evalCount = 0;
    let transientThrown = false;
    let runReadyCalls = 0;
    page.evaluate = async (fn, sel) => {
      evalCount++;
      // 前 1 次文档仍在 interactive，第 2 次模型文本仍为空占位，第 3 次起完全就绪
      const readyState = evalCount < 2 ? 'interactive' : 'complete';
      const modelText = evalCount < 3 ? '   ' : 'Gemini 3.8 Flash TTS';
      return { readyState, modelText };
    };
    page.waitForLoadState = async (state, opts) => {
      events.push(`loadState:${state}:${opts?.timeout > 0}`);
    };
    const origLocator = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [], selector);
      const base = origLocator(selector);
      if (selector === config.tts.run) {
        return patchLocator(base, {
          count() {
            if (!transientThrown && evalCount >= 3) {
              transientThrown = true;
              throw new Error('Execution context was destroyed, most likely because of a navigation');
            }
            runReadyCalls++;
            // 前 1 次音频编辑器已出现但 Run 按钮尚未挂载
            return runReadyCalls < 2 ? 0 : base.read().length;
          },
        });
      }
      return base;
    };
    return page;
  };

  queue.submit('tts', { request_id: 'ready-tts-1', session: 'ep-ready', prompt: 'hello' });
  await queue.worker;
  const first = queue.status('ready-tts-1');
  assert.equal(first.status, 'complete', first.error);
  assert.ok(events.includes('loadState:networkidle:true'), '新开标签页应等待 networkidle 沉淀');

  // 复用同一已预热标签页跑第 2 轮时，不再重复等待新页 networkidle
  events.length = 0;
  queue.submit('tts', { request_id: 'ready-tts-2', session: 'ep-ready', prompt: 'hello again' });
  await queue.worker;
  const second = queue.status('ready-tts-2');
  assert.equal(second.status, 'complete', second.error);
  assert.deepEqual(events, [], '复用已打开标签页不应重复等新页 networkidle');
});

test('提交前先激活浏览器窗口焦点并用拟人化鼠标移动轨迹完成点击', async t => {
  const { browser, runDraw } = await setupHarness(t);
  const create = browser.newPage;
  const trace = [];
  browser.focusWindow = async () => { trace.push('focusWindow'); };
  browser.newPage = () => {
    const page = create();
    const origBring = page.bringToFront.bind(page);
    page.bringToFront = async () => { trace.push('bringToFront'); return origBring(); };
    page.mouse = {
      async move(x, y, opts) { trace.push(`move:${opts?.steps ?? 1}`); },
      async down() { trace.push('down'); },
      async up() {
        trace.push('up');
        await page.locator('#run').click();
      },
    };
    const origLocator = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [], selector);
      const base = origLocator(selector);
      if (selector === '#run') {
        return patchLocator(base, {
          async scrollIntoViewIfNeeded() { trace.push('scroll'); },
          async boundingBox() { return { x: 800, y: 780, width: 90, height: 32 }; },
        });
      }
      return base;
    };
    return page;
  };
  const res = await runDraw('human-focus-click');
  assert.equal(res.status, 'complete', res.error);
  assert.deepEqual(trace.slice(-7), ['focusWindow', 'bringToFront', 'scroll', 'move:8', 'move:16', 'down', 'up']);
});

test('failure on open page captures debug screenshot and appends path without masking error', async t => {
  const { home, browser, runDraw } = await setupHarness(t);
  let shotTarget = null;
  const create = browser.newPage;
  browser.newPage = () => {
    const page = create();
    page.screenshot = async ({ path: out }) => {
      shotTarget = out;
      await writeFile(out, Buffer.from(png, 'base64'));
    };
    const origLocator = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('mat-dialog-container')) return dialogLocator(() => [{ text: 'Something went wrong', buttons: [] }], selector);
      return origLocator(selector);
    };
    return page;
  };
  const res = await runDraw('debug-shot-on-fail');
  assert.equal(res.status, 'blocked');
  assert.match(res.error, /现场截图：/);
  assert.ok(shotTarget, 'should invoke page.screenshot');
  const files = await readdir(join(home, 'debug'));
  const pngs = files.filter(f => f.endsWith('.png'));
  const logs = files.filter(f => f.endsWith('.log'));
  assert.equal(pngs.length, 1);
  assert.equal(logs.length, 1);
  assert.match(pngs[0], /^debug-shot-on-fail-browser-\d+\.png$/);
  assert.match(logs[0], /^debug-shot-on-fail-browser-\d+\.log$/);
});

test('failure screenshot downgrades non-safe errors and never masks original error when screenshot fails', async t => {
  const { home, browser, runDraw } = await setupHarness(t);
  const create = browser.newPage;
  let mode = 'raw-error';
  browser.newPage = () => {
    const page = create();
    page.screenshot = async ({ path: out }) => {
      if (mode === 'shot-crash') throw new Error('Target crashed during screenshot');
      await writeFile(out, Buffer.from(png, 'base64'));
    };
    if (mode === 'raw-error') {
      page.evaluate = async () => { throw new Error('page.evaluate: Target closed\nCall log: secret-internal-detail'); };
    }
    const origLocator = page.locator.bind(page);
    if (mode === 'shot-crash') {
      page.locator = selector => selector.startsWith('mat-dialog-container')
        ? dialogLocator(() => [{ text: 'Something went wrong', buttons: [] }], selector)
        : origLocator(selector);
    } else {
      page.locator = selector => selector.startsWith('mat-dialog-container')
        ? dialogLocator(() => [], selector)
        : origLocator(selector);
    }
    return page;
  };
  const rawRes = await runDraw('raw-err-downgrade');
  assert.equal(rawRes.status, 'blocked');
  assert.match(rawRes.error, /网页控件或浏览器操作未完成/);
  assert.match(rawRes.error, /现场截图：/);
  assert.doesNotMatch(rawRes.error, /Target closed|Call log|secret-internal-detail/);
  const files = await readdir(join(home, 'debug'));
  assert.ok(files.some(f => f.startsWith('raw-err-downgrade-')));

  mode = 'shot-crash';
  const crashRes = await runDraw('shot-crash-keep-cause');
  assert.equal(crashRes.status, 'blocked');
  assert.doesNotMatch(crashRes.error, /Target crashed during screenshot/);
  assert.doesNotMatch(crashRes.error, /现场截图：/);
});

test('store acquire reports holder PID status on server.lock conflict and ignores invalid PIDs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = acquire(root);
  try {
    assert.throws(() => acquire(root), err => {
      assert.match(err.message, /server\.lock/);
      assert.match(err.message, new RegExp(`持锁 PID ${process.pid} 运行中`));
      return true;
    });
  } finally {
    release();
  }
  await writeFile(join(root, 'server.lock'), '999999');
  assert.throws(() => acquire(root), /PID 999999 已不存在/);
  for (const invalid of ['0', 'abc', '999999999999', '-5']) {
    await writeFile(join(root, 'server.lock'), invalid);
    assert.throws(() => acquire(root), err => {
      assert.match(err.message, /server\.lock/);
      assert.doesNotMatch(err.message, /运行中|已不存在/);
      return true;
    });
  }
});

test('role=dialog 渲染的 Welcome to AI Studio 条款弹窗可自动点击 Continue 关闭', async t => {
  const { browser, runDraw } = await setupHarness(t, {
    ...drawConfig,
    draw: { ...drawConfig.draw, blocker: '[role="dialog"]' },
  });
  const create = browser.newPage;
  const events = [];
  browser.newPage = () => {
    const page = create();
    let dialogs = [{
      text: 'Welcome to AI Studio By clicking Continue you agree to Terms of Service and Privacy Policy',
      buttons: [{
        label: 'Continue',
        onHover: () => events.push('hover:role-welcome'),
        click: () => { events.push('click:role-welcome'); dialogs = []; },
      }],
    }];
    const locate = page.locator.bind(page);
    page.locator = selector => {
      if (selector.startsWith('[role="dialog"]')) return dialogLocator(() => dialogs, selector);
      return locate(selector);
    };
    return page;
  };
  const res = await runDraw('role-welcome-pass');
  assert.equal(res.status, 'complete', res.error);
  assert.deepEqual(events, ['hover:role-welcome', 'click:role-welcome']);
});
