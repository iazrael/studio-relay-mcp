import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useWorkbench, useGuard } from "../context";
import { post, lightPreview, copyText } from "../scope";
import { NativeMedia } from "../media/NativeMedia";
import { BodyMode, Dialog, State, useMobilePane } from "../ui";
import css from "../styles/tasks.css?inline";
const classes: Record<string, string> = {
  todo: "待处理",
  all: "全部",
  review: "待核对",
  download: "待补下载",
  resubmit: "未提交",
  resume: "待恢复",
  active: "进行中",
  done: "已完成",
  history: "已重试",
};
const labels: Record<string, string> = {
  studio_reconcile: "核对原页（Studio）",
  flow_reconcile: "核对原任务（Flow）",
  job_retry_download: "补下载（Studio）",
  flow_download: "补下载（Flow）",
  resume: "恢复提交",
  resubmit: "检查并重新提交",
  collect_retry: "收录到素材库",
};
const consequences: Record<string, string> = {
  studio_reconcile:
    "第一步只核对原网页并返回摘要，不生成；人工确认摘要后才按原编号补下载。",
  flow_reconcile: "按原任务编号核对状态并只补下载已有产物，不重新生成。",
  job_retry_download: "只补下载已确认的产物，不重新生成。",
  flow_download: "只补下载已确认的产物，不重新生成。",
  resume: "用原工具、原编号和相同参数继续提交，会继续生成。",
  resubmit:
    "本次没有提交。确认平台与页面已恢复正常后，按原参数发起新任务，保留本次记录。",
  collect_retry: "复制已确认产物到当前工程素材库，不覆盖文件，不改变分镜。",
};
const order = [
  "collect_retry",
  "job_retry_download",
  "flow_download",
  "studio_reconcile",
  "flow_reconcile",
  "resume",
  "resubmit",
];
type Confirm = {
  id: string;
  action: string;
  fingerprint?: string;
  summary?: string;
};
type Task = {
  id: string;
  kindLabel: string;
  recovery: string;
  recoveryLabel: string;
  recoveryHint?: string;
  created: string;
  actions?: string[];
  downloadRetryable?: boolean;
  replacementId?: string;
  previousRequestId?: string;
  blockingRequestIds?: string[];
  externalBlockers?: boolean;
  sourceLink?: { url: string; label: string; workflow?: boolean };
  unavailable?: string;
  args?: Record<string, unknown>;
  media?: { url: string; kind?: string; role?: string; name?: string }[];
  error?: unknown;
  [key: string]: unknown;
};

function TaskDiagnostics({
  task,
  meta,
}: {
  task: Task;
  meta?: Record<string, unknown>;
}) {
  const plan = task.plan as Record<string, unknown> | undefined;
  const fields: Record<string, unknown> = {
    工具: task.kindLabel,
    状态: task.recoveryLabel + "（" + String(task.state ?? "—") + "）",
    创建时间: task.created,
    会话: plan?.sessionKey,
    模型: plan?.modelId,
    思考等级: plan?.thinkingLevel,
    生成超时: plan?.timeoutMs,
  };
  const sections = [
    ["关联槽位", task.slots],
    ["生成参数", task.args],
    ["执行选项", plan?.options],
    ["执行结果", task.result],
    ["错误信息", task.error],
  ];
  return (
    <details className="job-diagnostics">
      <summary>技术详情</summary>
      <dl className="kv detail__meta">
        {Object.entries(fields)
          .filter(([, v]) => v != null)
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{String(v)}</dd>
            </Fragment>
          ))}
      </dl>
      {sections
        .filter(([, v]) => v != null)
        .map(([k, v]) => (
          <section className="detail__section" key={String(k)}>
            <h3 className="detail__heading">{String(k)}</h3>
            <pre className="kv__pre">
              {typeof v === "string" ? v : JSON.stringify(v, null, 2)}
            </pre>
          </section>
        ))}
      {meta && (
        <p className="detail__foot">
          数据截至 {String(meta.readAt ?? "—")} · 来源{" "}
          {String(meta.source ?? "—")}
        </p>
      )}
    </details>
  );
}
function TaskMedia({ item }: { item: NonNullable<Task["media"]>[number] }) {
  const { scope } = useWorkbench(),
    [zoom, setZoom] = useState(false),
    [failed, setFailed] = useState(false),
    src = scope.media(
      item.url,
      lightPreview() && item.kind !== "audio" ? "proxy" : undefined,
    ),
    kind =
      item.kind ??
      (/\.mp4|\.webm/.test(item.url)
        ? "video"
        : /\.wav|\.mp3/.test(item.url)
          ? "audio"
          : "image");
  return (
    <div className="media-item">
      <p className="media-item__head">
        <span
          className={
            "media-item__role" +
            (item.role === "result" ? " media-item__role--result" : "")
          }
        >
          {item.role === "result" ? "产物" : "参考图"}
        </span>
        <span>{item.name ?? item.role}</span>
      </p>
      <div className="media-item__body">
        {failed ? (
          <p className="media-item__error">
            媒体无法预览，文件可能已移动或损坏。
          </p>
        ) : kind === "video" || kind === "audio" ? (
          <NativeMedia
            kind={kind}
            src={src}
            surface="task"
            onError={() => setFailed(true)}
          />
        ) : (
          <button
            className="media-item__zoom"
            aria-label={"放大查看 " + (item.name ?? "图片")}
            onClick={() => setZoom(true)}
          >
            <img
              src={src}
              alt={item.name || item.role || "产物"}
              onError={() => setFailed(true)}
            />
          </button>
        )}
      </div>
      {lightPreview() && kind !== "audio" && (
        <a
          className="btn compact-action"
          href={scope.media(item.url)}
          target="_blank"
          rel="noopener"
        >
          查看原画
        </a>
      )}
      {zoom && (
        <Dialog
          id="media-lightbox"
          title={item.name ?? "产物"}
          className="lightbox"
          onClose={() => setZoom(false)}
        >
          <img src={scope.media(item.url)} alt={item.name ?? ""} />
        </Dialog>
      )}
    </div>
  );
}
export function Tasks() {
  const { scope, project } = useWorkbench(),
    navigate = useNavigate(),
    loc = useLocation(),
    qc = useQueryClient();
  const selected = new URLSearchParams(loc.search).get("task"),
    storageKey = "workbench:spa:tasks:" + scope.id + ":" + (project ?? "all");
  const [filter, setFilter] = useState(() =>
      selected
        ? "all"
        : (sessionStorage.getItem(storageKey + ":filter") ?? "todo"),
    ),
    [q, setQ] = useState(
      () => selected ?? sessionStorage.getItem(storageKey + ":query") ?? "",
    ),
    [filters, setFilters] = useState(false),
    [showSlots, setShowSlots] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null),
    [step, setStep] = useState<Confirm | null>(null),
    [status, setStatus] = useState<{
      id: string;
      title: string;
      replacementId?: string;
      error?: boolean;
    } | null>(null),
    [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useGuard(() => (busy ? "正在执行任务操作，请等待结束。" : null));
  useEffect(() => {
    sessionStorage.setItem(storageKey + ":filter", filter);
    sessionStorage.setItem(storageKey + ":query", q);
  }, [filter, q, storageKey]);
  const list = useInfiniteQuery({
    queryKey: [scope.id, "tasks", filter, q],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => {
      const p = new URLSearchParams({
        limit: "2000",
        offset: String(pageParam),
      });
      if (filter !== "all") p.set("class", filter);
      if (q.trim()) p.set("q", q.trim());
      return scope.json("/api/tasks?" + p, { signal });
    },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((s, p) => s + p.tasks.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
  });
  const rows: Task[] = list.data?.pages.flatMap((p) => p.tasks) || [],
    counts = list.data?.pages[0]?.classCounts || {},
    meta = list.data?.pages[0]?.meta;
  const detail = useQuery<{ task: Task; meta?: Record<string, unknown> }>({
    queryKey: [scope.id, "task", selected],
    enabled: !!selected,
    queryFn: ({ signal }) =>
      scope.json("/api/tasks/" + encodeURIComponent(selected!), { signal }),
  });
  const slots = useQuery<any>({
    queryKey: [scope.id, "slots"],
    queryFn: ({ signal }) => scope.json("/api/slots", { signal }),
    enabled: showSlots,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: [scope.id, "tasks"] });
    qc.invalidateQueries({ queryKey: [scope.id, "task"] });
    qc.invalidateQueries({ queryKey: [scope.id, "slots"] });
  };
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const event = new EventSource(scope.url("/api/events"));
    let t: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(t);
      t = setTimeout(refresh, 200);
    };
    event.onmessage = update;
    event.onopen = update;
    event.addEventListener("invalidate", update);
    return () => {
      event.close();
      clearTimeout(t);
    };
  }, [scope]);
  const href = (id: string | null) => {
    const p = new URLSearchParams(loc.search);
    if (id) p.set("task", id);
    else p.delete("task");
    return "/tasks.html?" + p;
  };
  useMobilePane(
    "detail",
    !!selected,
    () => navigate(href(null)),
    ".spa-topbar,.board",
  );
  const task = detail.data?.task,
    actions = [...(task?.actions || [])].sort(
      (a, b) => order.indexOf(a) - order.indexOf(b),
    );
  async function run(c: Confirm) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setConfirm(null);
    setStatus({ id: c.id, title: "正在执行「" + labels[c.action] + "」…" });
    try {
      const res = await scope.json(
        "/api/tasks/" + encodeURIComponent(c.id) + "/actions",
        post({
          action: c.action,
          confirmed: true,
          ...(c.fingerprint ? { fingerprint: c.fingerprint } : {}),
        }),
      );
      if (
        c.action === "studio_reconcile" &&
        !c.fingerprint &&
        res.fingerprint
      ) {
        const s = { ...c, fingerprint: res.fingerprint, summary: res.summary };
        setStep(s);
        setConfirm(s);
        setStatus(null);
      } else {
        setStep(null);
        setStatus({
          id: c.id,
          title: res.message ?? "操作完成",
          replacementId: res.replacementId,
        });
        refresh();
      }
    } catch (e) {
      setStep(null);
      setStatus({
        id: c.id,
        title: "操作失败：" + String(e) + "。不会自动重试，请先核对原任务。",
        error: true,
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <style>{css}</style>
      <BodyMode attrs={{ "data-detail": selected ? "open" : "closed" }} />
      <main className="layout spa-content">
        <section className="board" aria-label="任务列表">
          <div className="task-toolbar">
            <input
              id="task-search"
              type="search"
              placeholder="搜索任务编号"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button
              className="btn"
              id="task-filter-toggle"
              onClick={() => setFilters(true)}
            >
              筛选
            </button>
            <button className="btn" id="refresh" onClick={refresh}>
              刷新
            </button>
            <button className="btn" onClick={() => setShowSlots(!showSlots)}>
              执行槽位
            </button>
          </div>
          <div className="recovery-strip" id="recovery-strip">
            {["review", "download", "resubmit", "resume"]
              .filter((k) => counts[k] > 0)
              .map((k) => (
                <button
                  key={k}
                  className={"chip chip--" + k}
                  aria-pressed={filter === k}
                  onClick={() => setFilter(k)}
                >
                  {classes[k]} {counts[k]}
                </button>
              ))}
          </div>
          <div className="segmented" id="state-filter">
            {["todo", "all", "active", "done", "history"].map((k) => (
              <button
                key={k}
                data-class={k}
                aria-pressed={filter === k}
                onClick={() => setFilter(k)}
              >
                {classes[k]}
              </button>
            ))}
          </div>
          <p id="meta-text">
            {meta
              ? meta.serviceRunning
                ? "MCP 服务运行中"
                : "历史快照 · MCP 服务未运行"
              : ""}
          </p>
          {showSlots && (
            <section className="slots" id="slots-panel">
              <h3>执行槽位</h3>
              {slots.isLoading ? (
                "正在读取槽位…"
              ) : slots.isError ? (
                String(slots.error)
              ) : (
                <ul>
                  {slots.data?.slots?.map((s: any, i: number) => (
                    <li key={i}>
                      {s.instance} · {s.tool} · {s.slot} · {s.phase} ·{" "}
                      {s.reason}
                    </li>
                  ))}
                  {slots.data?.legacy?.map((s: any) => (
                    <li key={s.request_id}>
                      升级前未决任务：{s.request_id} · {s.tool}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <div id="stage">
            {list.isLoading ? (
              <State title="正在读取生成任务…" />
            ) : list.isError ? (
              <State
                title="生成任务读取失败"
                detail={String(list.error)}
                action={
                  <button className="btn" onClick={() => list.refetch()}>
                    重试
                  </button>
                }
              />
            ) : !rows.length ? (
              <State
                title={filter === "todo" ? "待办已清空" : "暂无匹配任务"}
                action={
                  <button
                    className="btn"
                    onClick={() => {
                      setFilter("all");
                      setQ("");
                    }}
                  >
                    查看全部任务
                  </button>
                }
              />
            ) : (
              <ul className="task-list">
                {rows.map((t) => (
                  <li key={t.id}>
                    <button
                      className={
                        "task-row " + (selected === t.id ? "is-selected" : "")
                      }
                      data-id={t.id}
                      aria-pressed={selected === t.id}
                      onClick={() => navigate(href(t.id))}
                    >
                      <span className="task-row__main">
                        <span className="task-row__title">
                          <strong>{t.kindLabel}</strong>
                          <code className="task-row__id">{t.id}</code>
                        </span>
                        <span className="task-row__error">
                          {
                            (
                              {
                                review: t.downloadRetryable
                                  ? "补下载已有产物 ›"
                                  : "核对生成结果 ›",
                                download: "处理下载 ›",
                                resubmit: "处理未提交任务 ›",
                                resume: "查看恢复条件 ›",
                                history: "查看新任务 ›",
                              } as Record<string, string>
                            )[t.recovery]
                          }
                        </span>
                      </span>
                      <span className="task-row__side">
                        <span className={"badge badge--" + t.recovery}>
                          {classes[t.recovery] ?? t.recoveryLabel}
                        </span>
                        <time>{t.created?.slice(0, 16)}</time>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {list.hasNextPage && (
              <button
                className="btn task-more"
                disabled={list.isFetchingNextPage}
                onClick={() => list.fetchNextPage()}
              >
                加载更多
              </button>
            )}
          </div>
        </section>
        <aside className="detail" id="detail" aria-label="任务详情">
          {selected ? (
            <>
              <div className="detail__bar">
                <button
                  className="btn btn--ghost"
                  onClick={() => navigate(href(null))}
                >
                  返回
                </button>
                <code>{selected}</code>
              </div>
              {detail.isPending ? (
                <State title="读取任务详情" />
              ) : detail.isError ? (
                <State
                  title="任务详情读取失败"
                  detail={String(detail.error)}
                  action={
                    <button className="btn" onClick={() => detail.refetch()}>
                      重试
                    </button>
                  }
                />
              ) : (
                task && (
                  <div className="detail__scroll">
                    <h2>{task.kindLabel}</h2>
                    <div className={"banner banner--" + task.recovery}>
                      <strong>
                        {classes[task.recovery] ?? task.recoveryLabel}
                      </strong>
                      <p>{task.recoveryHint}</p>
                    </div>
                    <section className="detail__section task-actions">
                      <div className="task-actions__row">
                        {actions.map((a, i) => (
                          <button
                            key={a}
                            className={"btn " + (i === 0 ? "btn--primary" : "")}
                            data-action={a}
                            disabled={
                              busy ||
                              (a === "resubmit" &&
                                status?.id === task.id &&
                                !!status.replacementId)
                            }
                            onClick={() =>
                              setConfirm(
                                step?.id === task.id && a === "studio_reconcile"
                                  ? step
                                  : { id: task.id, action: a },
                              )
                            }
                          >
                            {step?.id === task.id && a === "studio_reconcile"
                              ? "查看核对摘要…"
                              : (labels[a] ?? a)}
                          </button>
                        ))}
                        {(task.replacementId ??
                          (status?.id === task.id
                            ? status.replacementId
                            : undefined)) && (
                          <Link
                            className="btn btn--primary"
                            to={href(
                              (task.replacementId ?? status!.replacementId)!,
                            )}
                          >
                            查看新任务
                          </Link>
                        )}
                        {task.blockingRequestIds?.map((id) => (
                          <Link key={id} className="btn" to={href(id)}>
                            处理阻塞任务：{id}
                          </Link>
                        ))}
                        {task.sourceLink && (
                          <Link
                            className="btn"
                            to={scope.url(task.sourceLink.url)}
                          >
                            {task.sourceLink.label}
                          </Link>
                        )}
                        {task.recovery === "review" &&
                          !actions.length &&
                          !task.downloadRetryable && (
                            <button
                              className="btn"
                              onClick={async () => {
                                const text = [
                                  "任务：" + task.id,
                                  "工具：" + task.kindLabel,
                                  task.args?.prompt
                                    ? "原提示词：" + task.args.prompt
                                    : "",
                                ]
                                  .filter(Boolean)
                                  .join("\n");
                                try {
                                  await copyText(text);
                                  setStatus({ id: task.id, title: "已复制" });
                                } catch {
                                  setStatus({
                                    id: task.id,
                                    title: "复制失败，请长按编号",
                                  });
                                }
                              }}
                            >
                              复制核对信息
                            </button>
                          )}
                        {task.previousRequestId && (
                          <Link
                            className="btn"
                            to={href(task.previousRequestId)}
                          >
                            查看上次记录
                          </Link>
                        )}
                        {!actions.length &&
                          ["review", "download", "resubmit", "resume"].includes(
                            task.recovery,
                          ) && (
                            <button
                              className="btn btn--primary"
                              onClick={() => detail.refetch()}
                            >
                              刷新处理条件
                            </button>
                          )}
                      </div>
                      {task.externalBlockers && (
                        <p className="task-action-note">
                          另有任务占用执行资源，需等待其完成。
                        </p>
                      )}
                      {task.unavailable && (
                        <p className="task-action-note">{task.unavailable}</p>
                      )}
                      {status?.id === task.id && (
                        <p
                          role="status"
                          id="action-status"
                          className={
                            "action-status action-status--" +
                            (status.error ? "error" : busy ? "pending" : "ok")
                          }
                        >
                          {status.title}
                        </p>
                      )}
                    </section>
                    {task.error != null &&
                      ["review", "download", "resubmit", "resume"].includes(
                        task.recovery,
                      ) && (
                        <details className="task-error-details">
                          <summary>查看具体中断原因</summary>
                          <p className="kv__pre">{String(task.error)}</p>
                        </details>
                      )}
                    {task.media?.length ? (
                      <section className="detail__section detail__media">
                        <h3 className="detail__heading">产物与参考图</h3>
                        {task.media.map((m) => (
                          <TaskMedia key={m.url + ":" + m.role} item={m} />
                        ))}
                      </section>
                    ) : (
                      task.recovery === "done" && (
                        <p className="detail-media-note">
                          此任务已完成，没有可直接预览的本机媒体。
                        </p>
                      )
                    )}
                    <TaskDiagnostics task={task} meta={detail.data?.meta} />
                  </div>
                )
              )}
            </>
          ) : (
            <State title="选择任务查看详情" />
          )}
        </aside>
      </main>
      {filters && (
        <Dialog
          id="task-filter-dialog"
          title="任务筛选"
          onClose={() => setFilters(false)}
        >
          <label>
            搜索任务编号
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <div className="segmented">
            {Object.entries(classes).map(([k, label]) => (
              <button
                key={k}
                data-class={k}
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  setFilters(false);
                }}
              >
                {label} {counts[k] ?? ""}
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {confirm && (
        <Dialog
          id="action-dialog"
          className="confirm"
          title={
            confirm.fingerprint
              ? "核对摘要确认"
              : "确认「" + labels[confirm.action] + "」"
          }
          onClose={() => setConfirm(null)}
        >
          <p>
            对象：{confirm.id}。
            {confirm.fingerprint
              ? "确认后按原编号只补下载，不会重新生成。"
              : consequences[confirm.action]}
          </p>
          {confirm.summary && <pre>{confirm.summary}</pre>}
          {confirm.fingerprint && (
            <code>{confirm.fingerprint.slice(0, 12)}</code>
          )}
          <footer>
            <button
              className="btn"
              id="action-dialog-cancel"
              onClick={() => setConfirm(null)}
            >
              取消
            </button>
            <button
              className="btn btn--primary"
              id="action-dialog-confirm"
              onClick={() => run(confirm)}
            >
              {confirm.fingerprint ? "确认无误，补下载" : "确认执行"}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  );
}
