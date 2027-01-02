import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkbench, useGuard } from "../context";
import { projectPath, post, lightPreview } from "../scope";
import { NativeMedia } from "../media/NativeMedia";
import { BodyMode, Dialog, State, useMobilePane } from "../ui";
type Asset = {
  id: string;
  name: string;
  kind: string;
  path: string;
  url: string;
  bytes: number;
  duration?: number;
  taskIds?: string[];
  taskLinks?: { id: string; role: string }[];
  generation?: Record<string, unknown>;
};
type Project = { id: string; name: string };
const labels: Record<string, string> = {
  all: "全部",
  image: "图片",
  video: "视频",
  audio: "音频",
};
const version = (path: string) =>
  path.startsWith("制作/renders/")
    ? path.split("/")[2] || "renders"
    : path.startsWith("发布/")
      ? path.split("/")[1] || "发布"
      : "原始素材";
const output = (a: Asset) =>
  a.kind === "video" && /^(制作\/renders\/|发布\/)/.test(a.path);
function Preview({
  asset,
  project,
  onClose,
}: {
  asset: Asset;
  project: string;
  onClose: () => void;
}) {
  const { scope } = useWorkbench(),
    [original, setOriginal] = useState(false),
    [zoom, setZoom] = useState(false),
    [failed, setFailed] = useState(false);

  const src = scope.media(
    asset.url,
    lightPreview() && !original && asset.kind !== "audio" ? "proxy" : undefined,
  );
  const group = (roles: string[]) =>
    Array.from(
      new Set(
        (asset.taskLinks || [])
          .filter((a) => roles.includes(a.role))
          .map((a) => a.id),
      ),
    );
  const results = group(["result"]),
    refs = group(["reference"]),
    other = (asset.taskIds || []).filter(
      (id) => !results.includes(id) && !refs.includes(id),
    );
  const link = (id: string, label = id) => (
    <Link
      className="asset-task-link"
      to={scope.url(
        "/tasks.html?project=" +
          encodeURIComponent(project) +
          "&task=" +
          encodeURIComponent(id),
      )}
    >
      {label}
    </Link>
  );
  return (
    <>
      <div className="preview__bar">
        <button
          className="btn btn--ghost preview__close compact-action"
          onClick={onClose}
        >
          返回
        </button>
        <p className="preview__bar-name">{asset.name}</p>
      </div>
      <div className="preview__scroll">
        <h2 className="preview__title">{asset.name}</h2>
        <div className="media-stage">
          {asset.kind === "image" ? (
            <img src={src} alt={asset.name} onError={() => setFailed(true)} />
          ) : asset.kind === "video" ? (
            <NativeMedia
              kind="video"
              src={src}
              surface="asset"
              onError={() => setFailed(true)}
            />
          ) : (
            <NativeMedia
              kind="audio"
              src={src}
              surface="asset"
              onError={() => setFailed(true)}
            />
          )}
        </div>
        {failed && (
          <State
            title="无法解码素材"
            action={
              <button
                className="btn"
                onClick={() => {
                  setOriginal(true);
                  setFailed(false);
                }}
              >
                查看原画
              </button>
            }
          />
        )}
        {lightPreview() && asset.kind !== "audio" && (
          <button
            className="btn compact-action"
            onClick={() => setOriginal(!original)}
          >
            {original ? "切回轻量预览" : "查看原画"}
          </button>
        )}
        {asset.kind === "image" && (
          <button className="btn compact-action" onClick={() => setZoom(true)}>
            放大查看
          </button>
        )}
        <dl className="preview__meta">
          <dt>路径</dt>
          <dd>
            <code>{asset.path}</code>
          </dd>
          <dt>大小</dt>
          <dd>{(asset.bytes / 1024).toFixed(1)} KB</dd>
          <dt>类型</dt>
          <dd>{labels[asset.kind]}</dd>
          <dt>版本</dt>
          <dd>{version(asset.path)}</dd>
          {asset.generation &&
            Object.entries(asset.generation)
              .filter(([, v]) => typeof v === "string" && v)
              .map(([k, v]) => (
                <div key={k}>
                  <dt>
                    {(
                      {
                        text: "生成文本",
                        voice: "音色",
                        style: "配音风格",
                        prompt: "提示词",
                      } as Record<string, string>
                    )[k] || k}
                  </dt>
                  <dd className="preview__prompt">{String(v)}</dd>
                </div>
              ))}
          {results.length === 1 ? (
            <>
              <dt>生成记录</dt>
              <dd>{link(results[0], "查看生成任务")}</dd>
            </>
          ) : null}
          {(
            [
              [results.length === 1 ? [] : results, "生成记录"],
              [refs, "用作参考"],
              [other, "关联记录"],
            ] as [string[], string][]
          )
            .filter(([a]) => a.length)
            .map(([ids, title]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>
                  <details className="asset-task-group">
                    <summary>{ids.length} 个任务</summary>
                    <ul>
                      {ids.map((id) => (
                        <li key={id}>{link(id)}</li>
                      ))}
                    </ul>
                  </details>
                </dd>
              </div>
            ))}
        </dl>
      </div>
      {zoom && (
        <Dialog
          id="lightbox"
          className="lightbox"
          title={asset.name}
          onClose={() => setZoom(false)}
        >
          <img src={scope.media(asset.url)} alt={asset.name} />
        </Dialog>
      )}
    </>
  );
}
export function Projects() {
  const { scope, project } = useWorkbench(),
    navigate = useNavigate(),
    location = useLocation(),
    qc = useQueryClient();
  const projects = useQuery<{ projects: Project[]; writable: boolean }>({
    queryKey: [scope.id, "projects"],
    queryFn: ({ signal }) => scope.json("/api/projects", { signal }),
  });
  const selected = projects.data?.projects.find((p) => p.id === project);
  const assetQuery = useQuery<{ assets: Asset[] }>({
    queryKey: [scope.id, "assets", project],
    enabled: !!selected,
    queryFn: ({ signal }) =>
      scope.json("/api/projects/" + encodeURIComponent(project!) + "/assets", {
        signal,
      }),
  });
  const readiness = useQuery<any>({
    queryKey: [scope.id, "readiness", project],
    enabled: !!selected && !!projects.data?.writable,
    queryFn: ({ signal }) =>
      scope.json(
        "/api/projects/" + encodeURIComponent(project!) + "/readiness",
        { signal },
      ),
  });
  const all = assetQuery.data?.assets || [],
    writable = !!projects.data?.writable;
  const key = "workbench:spa:project:" + scope.id + ":" + project;
  const [filter, setFilter] = useState(false),
    [create, setCreate] = useState(false),
    [busy, setBusyState] = useState(false),
    [error, setError] = useState(""),
    [importStatus, setImportStatus] = useState("");
  const pendingWrite = useRef(false);
  const setBusy = (value: boolean) => {
    pendingWrite.current = value;
    setBusyState(value);
  };
  const [context, setContext] = useState(() => {
    const defaults = {
      q: "",
      kind: "all",
      version: "all",
      selected: "",
      view: "library",
    };
    try {
      return {
        ...defaults,
        ...JSON.parse(sessionStorage.getItem(key) || "{}"),
        ...(new URLSearchParams(location.search).get("view") === "outputs"
          ? { view: "outputs" }
          : {}),
      } as typeof defaults;
    } catch {
      return defaults;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(context));
    } catch {}
  }, [context, key]);
  const update = (patch: Partial<typeof context>) =>
    setContext((c) => ({ ...c, ...patch }));
  const setView = (view: string) => {
    update({ view, q: "", kind: "all", version: "all", selected: "" });
    const params = new URLSearchParams(location.search);
    if (view === "outputs") params.set("view", view);
    else params.delete("view");
    navigate(location.pathname + (params.size ? "?" + params : ""), {
      replace: true,
    });
  };
  const route = (p: string | null, r = "/", hash = "") =>
    scope.url(projectPath(p, r, hash));
  const goProject = (id: string | null) => navigate(route(id));
  const filtered = all.filter(
    (a) =>
      (context.view === "outputs" ? output(a) : true) &&
      (context.kind === "all" || a.kind === context.kind) &&
      (context.version === "all" || version(a.path) === context.version) &&
      (!context.q || a.path.toLowerCase().includes(context.q.toLowerCase())),
  );
  const current = filtered.find((a) => a.id === context.selected);
  useMobilePane(
    "preview",
    !!current,
    () => update({ selected: "" }),
    ".spa-topbar,.projects,.library",
  );
  useEffect(() => {
    if (assetQuery.isSuccess && context.selected && !current) {
      update({ selected: "" });
    }
  }, [assetQuery.isSuccess, context.selected, current]);
  const versions = [...new Set(all.map((a) => version(a.path)))];
  const file = useRef<HTMLInputElement>(null);
  useGuard(() => (pendingWrite.current ? "正在导入或创建，请等待操作结束。" : null));
  const ready = readiness.data,
    shots = ready?.shots ?? [],
    next = ["reconcile", "unknown", "prepare", "generate", "review", "pending"]
      .map((s) => shots.find((x: any) => x.state === s))
      .find(Boolean),
    actions: Record<string, [string, string, string]> = {
      reconcile: ["有原任务待核对", "核对任务", "#generation"],
      unknown: ["分镜需要核实", "核对镜头", ""],
      prepare: ["还有画面未准备", "补画面", "#prepare"],
      generate: ["可以准备候选视频", "生成候选", "#generation"],
      review: ["候选等待处理", "审看候选", "#review"],
      pending: ["生成任务进行中", "查看任务", "#generation"],
    };
  const nextAction = next ? actions[next.state] : null;
  const outputReady =
    !next && ready?.delivery?.state === "current" && all.some(output);
  const exporting = !next && ready?.delivery?.state === "in_progress";

  return (
    <>
      <BodyMode
        attrs={{
          "data-view": selected ? "assets" : "projects",
          "data-preview": current ? "open" : "closed",
        }}
      />
      <div className="shell spa-content">
        <nav className="projects" aria-label="项目列表">
          <div className="project-list-bar">
            <p className="pane-title">项目列表</p>
            {writable && (
              <button
                className="btn btn--primary compact-action"
                id="create-project"
                data-glyph="plus"
                onClick={() => setCreate(true)}
              >
                新建项目
              </button>
            )}
          </div>
          <ul className="projects__list" id="project-list">
            {projects.data?.projects.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className={
                    "project-item " + (p.id === project ? "is-selected" : "")
                  }
                  aria-pressed={p.id === project}
                  onClick={() => goProject(p.id)}
                >
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
          {projects.isError && (
            <State
              title="项目读取失败"
              detail={String(projects.error)}
              action={
                <button className="btn" onClick={() => projects.refetch()}>
                  重试
                </button>
              }
            />
          )}
        </nav>
        <main className="library" aria-label="素材库">
          {selected ? (
            <>
              <div className="library__nav">
                <button
                  className="btn btn--ghost compact-action"
                  id="back-to-projects"
                  onClick={() => goProject(null)}
                >
                  项目
                </button>
                <p className="library__project" id="current-project">
                  {selected.name}
                </p>
                {writable && (
                  <button
                    className="btn compact-action"
                    id="import-assets"
                    data-glyph="upload"
                    disabled={busy}
                    onClick={() => file.current?.click()}
                  >
                    导入素材
                  </button>
                )}
                <input
                  ref={file}
                  id="asset-files"
                  type="file"
                  multiple
                  hidden
                  accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,.webm,.wav,.mp3,.m4a"
                  onChange={async (e) => {
                    const files = Array.from(e.target.files || []);
                    e.target.value = "";
                    if (!files.length || pendingWrite.current) return;
                    setBusy(true);
                    try {
                      for (const f of files) {
                        if (f.size > 100 * 1024 * 1024)
                          throw Error("文件超过 100 MiB");
                        await scope.json(
                          "/api/projects/" +
                            encodeURIComponent(selected.id) +
                            "/assets/import?name=" +
                            encodeURIComponent(f.name),
                          {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/octet-stream",
                            },
                            body: f,
                          },
                        );
                        setImportStatus("已导入 " + f.name);
                      }
                      setImportStatus("已导入 " + files.length + " 个素材");
                      await qc.invalidateQueries({
                        queryKey: [scope.id, "assets", project],
                      });
                    } catch (e) {
                      setImportStatus(String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </div>
              <section
                className="project-overview"
                id="project-overview"
                data-ready={String(assetQuery.isSuccess)}
              >
                <div className="project-cover">
                  {all.find((a) => a.kind === "image") && (
                    <img
                      src={scope.media(
                        all.find((a) => a.kind === "image")!.url,
                        "thumb",
                      )}
                      alt=""
                    />
                  )}
                </div>
                <div className="project-overview__body">
                  <p className="project-stage">
                    {all.some(output)
                      ? "已有输出"
                      : all.length
                        ? "已收录素材"
                        : "准备素材"}
                  </p>
                  <nav className="project-actions">
                    <Link
                      id="storyboard-link"
                      className="project-action compact-action"
                      data-glyph="film"
                      to={route(project, "/storyboard.html")}
                    >
                      分镜制作
                    </Link>
                    <Link
                      id="project-edit"
                      className="project-action compact-action"
                      data-glyph="scissors"
                      to={route(project, "/storyboard.html", "#timeline")}
                    >
                      时间轴剪辑
                    </Link>
                  </nav>
                </div>
              </section>
              {ready?.writable &&
                writable &&
                !(outputReady && context.view === "outputs") &&
                !(
                  !shots.length &&
                  !all.length &&
                  context.view === "library"
                ) && (
                  <section className="project-next-card" aria-label="下一步">
                    <div className="project-next-card__body">
                      <strong>
                        {ready.conflict
                          ? "草稿来源有变化"
                          : (nextAction?.[0] ??
                            (!shots.length
                              ? "尚未编排镜头"
                              : outputReady
                                ? "当前成片已完成"
                                : exporting
                                  ? "正在导出成片"
                                  : ready?.render?.state === "ready"
                                    ? "画面已就绪"
                                    : "剪辑待核对"))}
                      </strong>
                      <span>
                        {shots.filter((s: any) => s.adopted).length}/
                        {shots.length} 镜画面就绪
                      </span>
                    </div>
                    {outputReady ? (
                      <button
                        className="btn btn--primary project-next-card__action"
                        onClick={() => setView("outputs")}
                      >
                        查看成片
                      </button>
                    ) : (
                      <Link
                        className="btn btn--primary project-next-card__action"
                        to={scope.url(
                          projectPath(project) +
                            (next
                              ? "&shot=" + encodeURIComponent(next.shotId)
                              : "") +
                            (ready.conflict
                              ? ""
                              : (nextAction?.[2] ??
                                (!shots.length ? "#plan" : "#timeline"))),
                        )}
                      >
                        {ready.conflict
                          ? "核对草稿"
                          : (nextAction?.[1] ??
                            (!shots.length
                              ? "写分镜"
                              : exporting
                                ? "查看导出"
                                : "进入剪辑"))}
                      </Link>
                    )}
                  </section>
                )}
              <div className="asset-tabs" id="asset-tabs">
                {["library", "outputs"].map((v) => (
                  <button
                    type="button"
                    key={v}
                    data-view={v}
                    aria-pressed={context.view === v}
                    onClick={() => setView(v)}
                  >
                    {v === "library" ? "素材库" : "成片"}
                  </button>
                ))}
                {context.view === "library" && (
                  <div
                    className="mobile-inline-kinds"
                    role="group"
                    aria-label="按类型筛选"
                  >
                    {Object.entries(labels).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={context.kind === k}
                        data-kind={k}
                        onClick={() => update({ kind: k })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="mobile-filter"
                  aria-label="搜索与筛选"
                  onClick={() => setFilter(true)}
                >
                  <svg className="icon" aria-hidden="true" viewBox="0 0 24 24">
                    <circle cx="10.5" cy="10.5" r="6" />
                    <path d="M15 15l5 5" />
                  </svg>
                  <span className="visually-hidden">筛选</span>
                </button>
              </div>
              <div className="toolbar">
                <div className="field field--search">
                  <input
                    id="search"
                    type="search"
                    placeholder="搜索文件名"
                    value={context.q}
                    onChange={(e) => update({ q: e.target.value })}
                  />
                </div>
                <div className="segmented" id="kind-filter">
                  {Object.entries(labels).map(([k, label]) => (
                    <button
                      type="button"
                      key={k}
                      data-kind={k}
                      aria-pressed={context.kind === k}
                      onClick={() => update({ kind: k })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  id="asset-filter-toggle"
                  className="btn"
                  onClick={() => setFilter(true)}
                >
                  筛选
                </button>
              </div>
              <p id="import-status" role="status" hidden={!importStatus}>
                {importStatus}
              </p>
              <div id="stage" className="stage">
                {assetQuery.isPending ? (
                  <State title="正在读取素材" />
                ) : assetQuery.isError ? (
                  <State
                    title="素材读取失败"
                    detail={String(assetQuery.error)}
                    action={
                      <button
                        className="btn"
                        onClick={() => assetQuery.refetch()}
                      >
                        重试
                      </button>
                    }
                  />
                ) : filtered.length ? (
                  <ul className="grid">
                    {filtered.map((a) => (
                      <li key={a.id}>
                        <button
                          key={a.id}
                          className={
                            "card " +
                            (context.selected === a.id ? "is-selected" : "")
                          }
                          data-id={a.id}
                          aria-pressed={context.selected === a.id}
                          onClick={() => update({ selected: a.id })}
                        >
                          <div className="card__thumb">
                            {a.kind === "audio" ? (
                              <span
                                className="card__thumb-fallback"
                                aria-label="音频"
                              >
                                ♫
                              </span>
                            ) : (
                              <img
                                loading="lazy"
                                src={scope.media(a.url, "thumb")}
                                alt=""
                                onLoad={(e) =>
                                  e.currentTarget.classList.add("is-loaded")
                                }
                                onError={(e) => {
                                  if (
                                    a.kind === "image" &&
                                    !e.currentTarget.dataset.fallback
                                  ) {
                                    e.currentTarget.dataset.fallback = "1";
                                    e.currentTarget.src = scope.media(a.url);
                                  } else e.currentTarget.hidden = true;
                                }}
                              />
                            )}
                          </div>
                          <div className="card__meta">
                            <p className="card__name">{a.name}</p>
                            <p className="card__sub">
                              <span className="card__ver">
                                {version(a.path)}
                              </span>
                              <span>
                                {labels[a.kind]} {a.duration?.toFixed(2)}
                              </span>
                            </p>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <State
                    title={all.length ? "没有符合筛选的素材" : "暂无素材"}
                    action={
                      <Link
                        className="btn btn--primary"
                        to={route(project, "/storyboard.html", "#plan")}
                      >
                        写分镜
                      </Link>
                    }
                  />
                )}
              </div>
            </>
          ) : (
            <State title="选择项目" detail="打开项目后查看素材与分镜" />
          )}
        </main>
        <aside className="preview" id="preview" aria-label="预览">
          {current ? (
            <Preview
              key={current.id}
              asset={current}
              project={project!}
              onClose={() => update({ selected: "" })}
            />
          ) : (
            <p className="preview__empty">选择素材，在这里预览</p>
          )}
        </aside>
      </div>
      {filter && (
        <Dialog
          id="asset-filter-dialog"
          title="搜索与筛选"
          onClose={() => setFilter(false)}
        >
          <label>
            搜索文件名
            <input
              type="search"
              value={context.q}
              onChange={(e) => update({ q: e.target.value })}
            />
          </label>
          <label>
            版本
            <select
              value={context.version}
              onChange={(e) => update({ version: e.target.value })}
            >
              <option value="all">全部</option>
              {versions.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <button
            className="btn"
            onClick={() => update({ q: "", kind: "all", version: "all" })}
          >
            清除筛选
          </button>
        </Dialog>
      )}
      {create && (
        <Dialog
          id="project-create-dialog"
          title="新建项目"
          className="project-create-dialog"
          onClose={() => {
            if (!busy) setCreate(false);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (pendingWrite.current) return;
              setBusy(true);
              setError("");
              const f = new FormData(e.currentTarget);
              try {
                const res = await scope.json(
                  "/api/projects",
                  post({
                    number: Number(f.get("number")),
                    name: String(f.get("name")).trim(),
                  }),
                );
                await qc.invalidateQueries({
                  queryKey: [scope.id, "projects"],
                });
                setCreate(false);
                // The completed write no longer blocks its own navigation.
                setBusy(false);
                goProject(res.project?.id ?? res.id);
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              期数
              <input
                required
                name="number"
                id="project-number"
                type="number"
                min="1"
              />
            </label>
            <label>
              项目名称
              <input required name="name" id="project-name" />
            </label>
            <p role="alert">{error}</p>
            <button className="btn btn--primary" disabled={busy}>
              创建项目
            </button>
          </form>
        </Dialog>
      )}
    </>
  );
}
