import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
export function AI() {
  const { scope, project } = useWorkbench(),
    qc = useQueryClient();
  const caps = useQuery<{
    combinations: Combo[];
    enabled: boolean;
    requestPrefix: string;
    reason?: string;
    quotaState?: string;
  }>({
    queryKey: [scope.id, "ai-capabilities"],
    queryFn: ({ signal }) => scope.json("/api/ai/capabilities", { signal }),
  });
  const shot = useQuery<Shot>({
    queryKey: [scope.id, "ai-shot"],
    queryFn: ({ signal }) => scope.json("/api/ai/demo-shot", { signal }),
  });
  const [intent, setIntent] = useState(""),
    [combo, setCombo] = useState("0"),
    [prepared, setPrepared] = useState<Shot | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [id, setId] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [status, setStatus] = useState(""),
    [selected, setSelected] = useState("");
  const lock = useRef(false);
  const job = useQuery<Job>({
    queryKey: [scope.id, "ai-job", id],
    queryFn: ({ signal }) =>
      scope.json("/api/ai/suggestions/" + id, { signal }),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 400 : false),
  });
  const enabled = !!caps.data?.enabled,
    locked =
      uncertain ||
      busy ||
      [
        "pending",
        "running",
        "paused_quota",
        "needs_review",
        "waiting_approval",
      ].includes(job.data?.state ?? "");
  const invalidate = () => {
    setPrepared(null);
    setConfirmed(false);
  };
  useGuard(() => (busy ? "正在发送模拟请求，请等待操作结束。" : null));
  useEffect(() => {
    if (job.data?.state === "stale") {
      invalidate();
      shot.refetch();
    }
    if (job.data?.state === "paused_quota") {
      invalidate();
      caps.refetch();
    }
  }, [job.data?.state]);
  const action = async (name: string) => {
    if (lock.current || !id) return;
    lock.current = true;
    setBusy(true);
    setSelected("");
    try {
      await scope.json("/api/ai/suggestions/" + id + "/" + name, post({}));
      await job.refetch();
    } catch {
      setStatus("操作结果未确认，请重新核对原单。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const send = async () => {
    if (!confirmed || !prepared || locked || lock.current || !caps.data) return;
    lock.current = true;
    setBusy(true);
    setStatus("正在发送模拟请求");
    invalidate();
    setId(null);
    setSelected("");
    try {
      const result = await scope.json(
        "/api/ai/suggestions",
        post({
          requestId:
            caps.data.requestPrefix +
            crypto.getRandomValues(new Uint32Array(4)).join("-"),
          projectId: prepared.projectId,
          shotId: prepared.shotId,
          baseVersion: prepared.baseVersion,
          intent: intent.trim(),
          ...caps.data.combinations[Number(combo)],
          confirmed: true,
        }),
      );
      setId(result.id);
      setStatus("");
    } catch (e) {
      if (e instanceof ApiError) {
        setStatus("请求被拒绝（" + e.status + "），请重新核对。");
        if (e.status === 409) shot.refetch();
        if (e.status === 503) caps.refetch();
      } else {
        setUncertain(true);
        setStatus("发送结果未确认，无法核对编号；请停止并重启模拟演示后再试。");
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const scenario = async (name: string) => {
    if (lock.current || uncertain) return;
    lock.current = true;
    setBusy(true);
    try {
      await scope.json("/api/ai/demo-scenario", post({ scenario: name }));
      invalidate();
      if (name === "quota") await caps.refetch();
      else await shot.refetch();
      if (id) await job.refetch();
      setStatus(
        name === "quota"
          ? "额度暂停，禁止继续派发"
          : "模拟镜头已变化，请核对新版。",
      );
    } catch {
      setStatus("模拟状态未改变，请重新核对。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <style>{css}</style>
      <main
        className="ai-layout spa-content"
        data-unavailable={!enabled ? "" : undefined}
      >
        {enabled && (
          <section className="panel" id="ai-composer">
            <p className="eyebrow">模拟镜头 / 01</p>
            <h2>比较镜头建议</h2>
            <p>仅使用模拟镜头。选择只标记偏好，不写入工程。</p>
            <div id="shot">
              {shot.data &&
                [
                  "提示词：" + shot.data.prompt,
                  "旁白：" + shot.data.narration,
                  "约束：" + shot.data.constraints.join("、"),
                ].join("\n")}
            </div>
            <label htmlFor="intent">本次意图</label>
            <textarea
              id="intent"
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
              value={combo}
              onChange={(e) => {
                setCombo(e.target.value);
                invalidate();
              }}
            >
              {caps.data?.combinations.map((c, i) => (
                <option key={i} value={i}>
                  {c.provider} / {c.model} / {c.effort}
                </option>
              ))}
            </select>
            <button
              className="btn"
              id="prepare"
              disabled={locked || !shot.data || !intent.trim()}
              onClick={() => {
                setPrepared(shot.data!);
                setConfirmed(false);
              }}
            >
              查看发送内容
            </button>
            {prepared && (
              <>
                <div id="context">
                  {[
                    "发送前核对",
                    "意图：" + intent,
                    "提示词：" + prepared.prompt,
                    "旁白：" + prepared.narration,
                    "约束：" + prepared.constraints.join("、"),
                    "镜头版本：" + prepared.baseVersion,
                  ].join("\n")}
                </div>
                <label id="confirm-label">
                  <input
                    type="checkbox"
                    id="confirmed"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{" "}
                  我已核对本次模拟发送内容
                </label>
                <button
                  className="btn"
                  id="send"
                  disabled={!confirmed || locked}
                  onClick={send}
                >
                  确认并发送模拟请求
                </button>
              </>
            )}
          </section>
        )}
        <section className="panel">
          <div className="result-head">
            <div>
              <p className="eyebrow">建议对比</p>
              <h2>进度与结果</h2>
            </div>
            <button
              className="btn btn--ghost"
              id="refresh"
              disabled={!id || busy}
              onClick={() => {
                setStatus("");
                job.refetch();
              }}
            >
              重新核对状态
            </button>
          </div>
          <p id="status" role="status">
            {status ||
              (job.isError
                ? "连接中断，请重新核对原单；不会自动重发。"
                : job.data
                  ? states[job.data.state]
                  : enabled
                    ? "等待准备请求"
                    : caps.isPending
                      ? "正在检查模拟服务"
                      : caps.data?.reason === "paused_quota"
                        ? "额度暂停，禁止继续派发。"
                        : "模拟服务未启用。可返回素材库继续制作。")}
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
          {job.data &&
            ["running", "ready", "paused_quota"].includes(job.data.state) && (
              <div id="actions">
                {job.data.state !== "ready" && (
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
            {job.data?.state === "ready" &&
              job.data.suggestions.map((s) => (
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
                    onClick={async () => {
                      const check = await job.refetch();
                      if (
                        check.data?.state === "ready" &&
                        check.data.suggestions.some((x) => x.id === s.id)
                      ) {
                        setSelected(s.id);
                        setStatus(
                          "已标记建议 " + s.id + " 为偏好；未写入工程。",
                        );
                      }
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
