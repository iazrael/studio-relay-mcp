import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useWorkbench, useGuard } from "../context";
import { post, projectPath, ApiError } from "../scope";
import css from "../styles/ai.css?inline";
const states: Record<string, string> = {
  pending: "等待派发",
  running: "模拟处理中",
  ready: "三条建议已就绪",
  rejected: "已拒绝整组建议",
  cancelled: "已确认中止",
  stale: "镜头已变化，建议已过期",
  paused_quota: "额度暂停，禁止继续派发",
  needs_review: "状态未确认，请人工核对原单",
  waiting_approval: "工具请求已暂停",
  failed: "建议校验失败",
};
type Combo = { provider: string; model: string; effort: string };
type Shot = {
  projectId: string;
  shotId: string;
  baseVersion: string;
  prompt: string;
  narration: string;
  constraints: string[];
};
type Suggestion = {
  id: string;
  reason: string;
  diff: { field: string; before: string; after: string }[];
  generationCount: number;
};
type Job = { id: string; state: string; suggestions: Suggestion[] };
type Caps = {
  combinations: Combo[];
  enabled: boolean;
  requestPrefix: string;
  reason?: string;
  quotaState?: string;
};
type Runtime = {
  revision: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  active: boolean;
  caps: Caps | null;
  shot: Shot | null;
  jobId: string | null;
  busy: boolean;
  locked: boolean;
  uncertain: boolean;
  needsShot: boolean;
};
const unknownResult =
  "发送结果未确认，无法核对编号；请停止并重启模拟演示后再试。";
export function AI() {
  const { scope, project } = useWorkbench();
  const runtime = useRef<Runtime>({
    revision: 0,
    timer: undefined,
    active: true,
    caps: null,
    shot: null,
    jobId: null,
    busy: false,
    locked: false,
    uncertain: false,
    needsShot: false,
  });
  const [caps, setCaps] = useState<Caps | null>(null),
    [shot, setShot] = useState<Shot | null>(null),
    [job, setJob] = useState<Job | null>(null),
    [intent, setIntent] = useState(""),
    [combo, setCombo] = useState("0"),
    [prepared, setPrepared] = useState<Shot | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [status, setStatus] = useState("正在检查模拟服务"),
    [selected, setSelected] = useState(""),
    [enabled, setEnabled] = useState(false);
  const invalidate = () => {
    setPrepared(null);
    setConfirmed(false);
  };
  const next = () => {
    clearTimeout(runtime.current.timer);
    return ++runtime.current.revision;
  };
  const current = (ticket: number, id?: string) =>
    runtime.current.active &&
    ticket === runtime.current.revision &&
    (id === undefined || id === runtime.current.jobId);
  const updateBusy = (value: boolean) => {
    runtime.current.busy = value;
    setBusy(value);
  };
  const updateLocked = (value: boolean) => {
    runtime.current.locked = value;
    setLocked(value);
  };
  const updateCaps = (data: Caps) => {
    runtime.current.caps = data;
    setCaps(data);
  };
  const updateShot = (data: Shot) => {
    runtime.current.shot = data;
    setShot(data);
  };
  const api = (path: string, body?: unknown) =>
    scope.json("/api/ai/" + path, body === undefined ? undefined : post(body));
  useGuard(() =>
    runtime.current.busy ? "正在发送模拟请求，请等待操作结束。" : null,
  );
  useEffect(() => {
    runtime.current.active = true;
    const ticket = next();
    void Promise.all([api("demo-shot"), api("capabilities")])
      .then(([fresh, cap]) => {
        if (!current(ticket)) return;
        updateShot(fresh);
        updateCaps(cap);
        setEnabled(!!cap.enabled);
        if (cap.enabled) setStatus("等待准备请求");
        else
          setStatus(
            cap.reason === "paused_quota"
              ? "额度暂停，禁止继续派发。"
              : "模拟服务未启用。可返回素材库继续制作。",
          );
      })
      .catch(() => {
        if (current(ticket))
          setStatus("模拟服务未启用。可返回素材库继续制作。");
      });
    return () => {
      runtime.current.active = false;
      next();
    };
  }, [scope]);
  async function reloadShot(ticket: number) {
    runtime.current.needsShot = true;
    invalidate();
    try {
      const fresh = await api("demo-shot");
      if (!current(ticket)) return false;
      updateShot(fresh);
      runtime.current.needsShot = false;
      return true;
    } catch {
      if (current(ticket))
        setStatus("镜头读取失败，请点击“查看发送内容”重新读取。");
      return false;
    }
  }
  async function renderJob(
    data: Job,
    id: string,
    ticket: number,
    preference?: string,
  ) {
    if (!current(ticket, id)) return;
    setJob(data);
    const paused = runtime.current.caps?.quotaState === "exhausted";
    setStatus(
      paused
        ? "额度暂停，禁止继续派发"
        : states[data.state] || "状态未知，请人工核对",
    );
    updateLocked(
      paused ||
        [
          "pending",
          "running",
          "paused_quota",
          "needs_review",
          "waiting_approval",
        ].includes(data.state),
    );
    if (data.state === "paused_quota") {
      if (runtime.current.caps)
        updateCaps({
          ...runtime.current.caps,
          enabled: false,
          quotaState: "exhausted",
        });
      invalidate();
    }
    if (data.state !== "ready") setSelected("");
    if (data.state === "stale") {
      invalidate();
      if ((await reloadShot(ticket)) && current(ticket, id))
        setStatus("镜头已变化，建议已过期；请核对新版后重新确认。");
      return;
    }
    if (
      data.state === "ready" &&
      preference &&
      data.suggestions.some((s) => s.id === preference)
    ) {
      setSelected(preference);
      setStatus("已标记建议 " + preference + " 为偏好；未写入工程。");
    }
  }
  async function readJob(ticket: number, id: string, preference?: string) {
    try {
      const data = await api("suggestions/" + id);
      if (!current(ticket, id)) return;
      await renderJob(data, id, ticket, preference);
      if (current(ticket, id) && data.state === "running")
        runtime.current.timer = setTimeout(refresh, 400);
    } catch {
      if (current(ticket, id)) {
        // Keep the known job identity and lock but do not display stale cards.
        setJob(null);
        setStatus(
          preference
            ? "连接中断，无法核对建议；请重新核对状态。"
            : "连接中断，请重新核对原单；不会自动重发。",
        );
      }
    }
  }
  async function refresh() {
    const r = runtime.current;
    if (r.busy && !r.jobId) {
      setStatus("正在发送模拟请求，请稍候。");
      return;
    }
    const ticket = next(),
      id = r.jobId;
    if (!id) {
      setStatus(r.uncertain ? unknownResult : "暂无请求。");
      return;
    }
    await readJob(ticket, id);
  }
  async function prepare() {
    const r = runtime.current;
    if (r.uncertain) {
      setStatus(unknownResult);
      return;
    }
    if (r.needsShot && !(await reloadShot(next()))) return;
    if (!r.shot || !r.caps?.enabled) {
      setStatus(
        r.caps?.quotaState === "exhausted"
          ? "额度暂停，禁止继续派发。"
          : "模拟服务未启用。可返回素材库继续制作。",
      );
      return;
    }
    if (r.locked || r.busy) {
      setStatus("请先核对当前请求。");
      return;
    }
    if (!intent.trim()) {
      setStatus("请填写本次意图。");
      return;
    }
    setPrepared(r.shot);
    setConfirmed(false);
  }
  async function send() {
    const r = runtime.current;
    if (
      r.busy ||
      r.locked ||
      r.uncertain ||
      !confirmed ||
      !prepared ||
      !r.caps?.enabled
    )
      return;
    const input = {
      requestId:
        r.caps.requestPrefix +
        crypto.getRandomValues(new Uint32Array(4)).join("-"),
      projectId: prepared.projectId,
      shotId: prepared.shotId,
      baseVersion: prepared.baseVersion,
      intent: intent.trim(),
      ...r.caps.combinations[Number(combo)],
      confirmed: true,
    };
    const ticket = next();
    updateBusy(true);
    updateLocked(true);
    r.jobId = null;
    setJob(null);
    setSelected("");
    invalidate();
    setStatus("正在发送模拟请求");
    try {
      const result = await api("suggestions", input);
      if (!current(ticket)) return;
      r.jobId = result.id;
      updateBusy(false);
      await readJob(ticket, result.id);
    } catch (error) {
      if (!current(ticket)) return;
      if (error instanceof ApiError) {
        updateLocked(false);
        if (error.status === 409 && error.body.error === "stale") {
          setStatus("镜头已变化，原版本已过期，请核对新版后重新确认。");
          await reloadShot(ticket);
        } else if (error.status === 503) {
          if (r.caps)
            updateCaps({ ...r.caps, enabled: false, quotaState: "unknown" });
          updateLocked(true);
          setStatus("模拟服务拒绝派发，已暂停；请重启演示并核对状态。");
        } else
          setStatus(
            "请求被拒绝（" + error.status + "），请检查输入后重新确认。",
          );
      } else {
        r.uncertain = true;
        updateLocked(true);
        setStatus(unknownResult);
      }
    } finally {
      if (current(ticket)) updateBusy(false);
    }
  }
  async function action(name: string) {
    const r = runtime.current,
      id = r.jobId;
    if (r.busy || !id) return;
    const ticket = next();
    updateBusy(true);
    setSelected("");
    setJob(null);
    try {
      await api("suggestions/" + id + "/" + name, {});
      if (current(ticket, id)) await readJob(ticket, id);
    } catch {
      if (current(ticket, id)) setStatus("操作结果未确认，请重新核对原单。");
    } finally {
      if (current(ticket, id)) updateBusy(false);
    }
  }
  async function scenario(name: string) {
    const r = runtime.current;
    if (r.busy || r.uncertain) return;
    const ticket = next();
    updateBusy(true);
    try {
      await api("demo-scenario", { scenario: name });
      if (!current(ticket)) return;
      if (name === "quota") {
        const cap = await api("capabilities");
        if (!current(ticket)) return;
        updateCaps(cap);
        updateLocked(true);
        invalidate();
      }
      if (r.jobId) await readJob(ticket, r.jobId);
      else if (
        name === "stale" &&
        (await reloadShot(ticket)) &&
        current(ticket)
      )
        setStatus("模拟镜头已变化，请核对新版。");
      if (current(ticket) && name === "quota")
        setStatus("额度暂停，禁止继续派发");
    } catch {
      if (current(ticket)) setStatus("模拟状态未改变，请重新核对。");
    } finally {
      if (current(ticket)) updateBusy(false);
    }
  }
  return (
    <>
      <style>{css}</style>
      <main
        className="ai-layout spa-content"
        data-unavailable={!enabled ? "" : undefined}
      >
        <section className="panel" id="ai-composer" hidden={!enabled}>
          <p className="eyebrow">模拟镜头 / 01</p>
          <h2>比较镜头建议</h2>
          <p>仅使用模拟镜头。选择只标记偏好，不写入工程。</p>
          <div id="shot">
            {shot &&
              [
                "提示词：" + shot.prompt,
                "旁白：" + shot.narration,
                "约束：" + shot.constraints.join("、"),
              ].join("\n")}
          </div>
          <label htmlFor="intent">本次意图</label>
          <textarea
            id="intent"
            disabled={!enabled}
            maxLength={1000}
            rows={3}
            value={intent}
            onChange={(e) => {
              setIntent(e.target.value);
              invalidate();
            }}
          />
          <label htmlFor="combination">可用组合</label>
          <select
            id="combination"
            disabled={!enabled}
            value={combo}
            onChange={(e) => {
              setCombo(e.target.value);
              invalidate();
            }}
          >
            {caps?.combinations.map((c, i) => (
              <option key={i} value={i}>
                {c.provider} / {c.model} / {c.effort}
              </option>
            ))}
          </select>
          <button
            className="btn"
            id="prepare"
            disabled={!enabled || busy}
            onClick={prepare}
          >
            查看发送内容
          </button>
          <div id="context" hidden={!prepared}>
            {[
              "发送前核对",
              "意图：" + intent,
              "提示词：" + prepared?.prompt,
              "旁白：" + prepared?.narration,
              "约束：" + prepared?.constraints.join("、"),
              "镜头版本：" + prepared?.baseVersion,
            ].join("\n")}
          </div>
          <label id="confirm-label" hidden={!prepared}>
            <input
              type="checkbox"
              id="confirmed"
              checked={confirmed}
              disabled={!enabled || !prepared || locked}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{" "}
            我已核对本次模拟发送内容
          </label>
          <button
            className="btn"
            id="send"
            disabled={!enabled || !prepared || !confirmed || locked || busy}
            onClick={send}
          >
            确认并发送模拟请求
          </button>
        </section>
        <section className="panel">
          <div className="result-head">
            <div>
              <p className="eyebrow">建议对比</p>
              <h2>进度与结果</h2>
            </div>
            <button
              className="btn btn--ghost"
              id="refresh"
              disabled={!enabled || busy}
              onClick={refresh}
            >
              重新核对状态
            </button>
          </div>
          <p id="status" role="status">
            {status}
          </p>
          {!enabled && (
            <Link
              className="btn btn--primary"
              id="ai-return-project"
              to={scope.url(
                projectPath(project, project ? "/storyboard.html" : "/"),
              )}
            >
              {project ? "继续制作分镜" : "选择项目"}
            </Link>
          )}
          {job && ["running", "ready", "paused_quota"].includes(job.state) && (
            <div id="actions">
              {job.state !== "ready" && (
                <button
                  className="btn btn--ghost"
                  id="abort"
                  disabled={busy}
                  onClick={() => action("abort")}
                >
                  中止请求
                </button>
              )}
              <button
                className="btn btn--ghost"
                id="reject"
                disabled={busy}
                onClick={() => action("reject")}
              >
                拒绝整组
              </button>
            </div>
          )}
          <div id="suggestions">
            {job?.state === "ready" &&
              job.suggestions.map((s) => (
                <article
                  key={s.id}
                  className={
                    "suggestion " +
                    (selected === s.id ? "suggestion--selected" : "")
                  }
                >
                  <strong>
                    建议 {s.id} · {s.reason}
                  </strong>
                  {s.diff.map((d, i) => (
                    <p key={i}>
                      {(d.field === "prompt" ? "提示词" : "旁白") +
                        "\n之前：" +
                        d.before +
                        "\n之后：" +
                        d.after}
                    </p>
                  ))}
                  <p>日后预计生成 {s.generationCount} 次，本次生成 0 次</p>
                  <button
                    className="btn"
                    aria-pressed={selected === s.id}
                    onClick={() => {
                      const id = runtime.current.jobId;
                      if (id && !runtime.current.busy)
                        void readJob(next(), id, s.id);
                    }}
                  >
                    {selected === s.id ? "已标记偏好" : "标记偏好"}
                  </button>
                </article>
              ))}
          </div>
          {enabled && (
            <details id="ai-scenarios">
              <summary>模拟异常</summary>
              <p>仅改变本次内存演示，重启后恢复。</p>
              <button
                id="simulate-stale"
                className="btn btn--ghost"
                onClick={() => scenario("stale")}
              >
                模拟镜头变化
              </button>
              <button
                id="simulate-quota"
                className="btn btn--ghost"
                onClick={() => scenario("quota")}
              >
                模拟额度耗尽
              </button>
            </details>
          )}
        </section>
      </main>
    </>
  );
}
