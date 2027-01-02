import React, {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { createRoot } from "react-dom/client";
import {
  createBrowserRouter,
  RouterProvider,
  Link,
  useLocation,
  useNavigate,
  useBlocker,
} from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { scopeFor, post, projectPath } from "./scope";
import { WorkbenchContext } from "./context";
import { Dialog, State } from "./ui";
import { Projects } from "./features/Projects";
import { Tasks } from "./features/Tasks";
import { AI } from "./features/AI";
const Editor = lazy(() =>
  import("./editor/Editor").then((m) => ({ default: m.Editor })),
);
import "./styles/style.css";
import "./styles/spa.css";
const registryEnabled = !!document.querySelector(
  'meta[name="workspace-registry"]',
);
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
const storage = (area: Storage, key: string, value?: string) => {
  try {
    if (value !== undefined) area.setItem(key, value);
    return area.getItem(key);
  } catch {
    return null;
  }
};
type Workspace = { id: string; name: string; available: boolean };
type Registry = {
  workspaces: Workspace[];
  writable: boolean;
  canCreate: boolean;
};
function Logout() {
  return document.querySelector('meta[name="workbench-auth"]') ? (
    <form method="post" action="/auth/logout">
      <button type="submit" className="btn btn--ghost">
        退出登录
      </button>
    </form>
  ) : null;
}
function WorkspacePicker({
  data,
  current,
  onSelect,
}: {
  data: Registry;
  current: string | null;
  onSelect: (id: string) => void;
}) {
  const [create, setCreate] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <>
      <div className="workspace-list">
        {data.workspaces.map((w) => (
          <button
            key={w.id}
            className="workspace-choice"
            disabled={!w.available || busy}
            aria-current={w.id === current ? "true" : undefined}
            onClick={() => onSelect(w.id)}
          >
            <span>{w.name || w.id}</span>
            <small>
              {!w.available ? "离线" : w.id === current ? "✓" : "›"}
            </small>
          </button>
        ))}
      </div>
      {!data.workspaces.length && (
        <p>暂无工作区。已有工程请先按转换指南登记。</p>
      )}
      {data.canCreate &&
        data.writable &&
        (!create ? (
          <button
            className="btn btn--ghost"
            data-glyph="plus"
            onClick={() => setCreate(true)}
          >
            新建工作区
          </button>
        ) : (
          <form
            className="workspace-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              setBusy(true);
              setError("");
              const f = new FormData(e.currentTarget);
              try {
                const r = await scopeFor(null).json(
                  "/api/workspaces",
                  post({
                    id: String(f.get("id")).trim(),
                    name: String(f.get("name")).trim(),
                    defaults: {
                      style: f.get("style"),
                      exportPreset: f.get("preset"),
                    },
                  }),
                );
                onSelect(r.workspace.id);
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              工作区名称
              <input
                name="name"
                required
                maxLength={80}
                placeholder="例如：脑洞科普"
              />
            </label>
            <label>
              目录标识
              <input
                name="id"
                required
                maxLength={20}
                pattern="[a-z][a-z0-9_]{0,19}"
                placeholder="例如：science"
              />
            </label>
            <details className="workspace-defaults">
              <summary>新建视频的默认设置</summary>
              <label>
                制作风格
                <select name="style">
                  <option value="science">科普</option>
                  <option value="travel">旅行</option>
                  <option value="tutorial">教程</option>
                </select>
              </label>
              <label>
                导出规格
                <select name="preset">
                  <option value="standard">1080p · 30 fps</option>
                  <option value="enhanced">1080p · 60 fps</option>
                </select>
              </label>
            </details>
            <p role="alert">{error}</p>
            <button className="btn btn--primary" disabled={busy}>
              创建并打开
            </button>
          </form>
        ))}
      <Logout />
    </>
  );
}
function App() {
  const location = useLocation(),
    navigate = useNavigate(),
    qc = useQueryClient();
  const params = new URLSearchParams(location.search),
    id = params.get("workspace"),
    project = params.get("project");
  const path = location.pathname,
    route = /storyboard|editor/.test(path)
      ? "editor"
      : /tasks/.test(path)
        ? "tasks"
        : /ai/.test(path)
          ? "ai"
          : "projects";
  const registry = useQuery<Registry>({
    queryKey: ["workspace-registry"],
    queryFn: () => scopeFor(null).json("/api/workspaces"),
    enabled: registryEnabled,
  });
  const scope = useMemo(() => scopeFor(id), [id]),
    current = registry.data?.workspaces.find((w) => w.id === id && w.available);
  const [picker, setPicker] = useState(false);
  const guards = useRef(new Set<() => string | null>());
  const registerGuard = useCallback((fn: () => string | null) => {
    guards.current.add(fn);
    return () => {
      guards.current.delete(fn);
    };
  }, []);
  const reason = () => [...guards.current].map((fn) => fn()).find(Boolean);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname +
        currentLocation.search +
        currentLocation.hash !==
        nextLocation.pathname + nextLocation.search + nextLocation.hash &&
      !!reason(),
  );
  useEffect(() => {
    if (blocker.state === "blocked") {
      const text = reason();
      if (text && text.startsWith("正在")) blocker.reset();
      else if (window.confirm(text || "放弃未保存的修改？")) blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);
  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      if (reason()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, []);
  const select = (dest: string, preserve: boolean) => {
    // Remember only a successfully committed workspace route (effect below).
    // A busy/dirty navigation blocker may reject this selection.
    const next = scopeFor(dest);
    setPicker(false);
    qc.invalidateQueries({ queryKey: ["workspace-registry"] });
    navigate(
      next.url(
        preserve
          ? path + location.search + location.hash
          : route === "tasks"
            ? "/tasks.html"
            : projectPath(
                storage(sessionStorage, "workbench:last-project:" + dest),
                "/",
              ),
      ),
    );
  };
  useEffect(() => {
    if (
      registryEnabled &&
      !id &&
      route === "projects" &&
      !location.search &&
      !location.hash &&
      registry.data
    ) {
      const w = registry.data.workspaces.find(
        (w) =>
          w.available &&
          w.id === storage(localStorage, "workbench:last-workspace"),
      );
      if (w) navigate(scopeFor(w.id).url("/"), { replace: true });
    }
  }, [registry.data, id, route, location.search, location.hash, navigate]);
  const ready = !registryEnabled || !!current;
  useEffect(() => {
    document.documentElement.dataset.workspaceReady = String(ready);
    return () => {
      delete document.documentElement.dataset.workspaceReady;
    };
  }, [ready]);
  useEffect(() => {
    if (current) storage(localStorage, "workbench:last-workspace", current.id);
    if (project && id)
      storage(sessionStorage, "workbench:last-project:" + id, project);
  }, [id, project, current?.id]);
  if (!ready)
    return (
      <main className="workspace-gate">
        <section>
          <h1>
            {registry.isError
              ? "工作区暂不可用"
              : id
                ? "工作区不可用"
                : "选择工作区"}
          </h1>
          {registry.isPending ? (
            <p role="status">正在读取工作区</p>
          ) : registry.data ? (
            <WorkspacePicker
              data={registry.data}
              current={id}
              onSelect={(v) => select(v, !id)}
            />
          ) : (
            <State
              title="读取失败"
              detail={String(registry.error)}
              action={
                <button onClick={() => registry.refetch()}>重新读取</button>
              }
            />
          )}
        </section>
      </main>
    );
  const ctx = { scope, project, registerGuard };
  return (
    <WorkbenchContext.Provider value={ctx}>
      {route !== "editor" && (
        <header className="topbar spa-topbar">
          <h1 className="topbar__title">
            {current ? (
              <button
                className="workspace-switch"
                title={"切换工作区：" + current.name}
                aria-label={"切换工作区：" + current.name}
                onClick={() => setPicker(true)}
              >
                {current.name}
                <small>⌄</small>
              </button>
            ) : (
              "制作工作台"
            )}
          </h1>
          <nav className="topbar__actions" aria-label="工作台导航">
            {route !== "projects" && (
              <Link
                id={
                  route === "tasks"
                    ? "return-to-project"
                    : route === "ai"
                      ? "return-library"
                      : undefined
                }
                className="btn btn--ghost compact-action"
                data-glyph="library"

                to={scope.url(projectPath(project, "/"))}
              >
                素材库
              </Link>
            )}
            {project && route !== "projects" && (
              <Link
                className="btn btn--ghost compact-action"
                data-glyph="film"
                to={scope.url(projectPath(project))}
              >
                分镜
              </Link>
            )}
            <Link
              className="btn btn--ghost compact-action"
              data-glyph="list"
              id="project-tasks"
              aria-current={route === "tasks" ? "page" : undefined}
              to={scope.url(projectPath(project, "/tasks.html"))}
            >
              任务中心
            </Link>
            <Link
              className="btn btn--ghost compact-action"
              data-glyph="spark"
              aria-current={route === "ai" ? "page" : undefined}
              to={scope.url(
                document.documentElement.hasAttribute("data-cloudcli") &&
                  project
                  ? projectPath(project, "/storyboard.html", "#suggestions")
                  : projectPath(project, "/ai.html"),
              )}
            >
              AI 助手
            </Link>
          </nav>
        </header>
      )}
      <React.Fragment key={id ?? "default"}>
        {route === "projects" ? (
          <Projects key={project ?? "none"} />
        ) : route === "tasks" ? (
          <Tasks key={project ?? "all"} />
        ) : route === "ai" ? (
          <AI />
        ) : (
          <Suspense fallback={<State title="正在加载分镜编辑器" />}>
            <Editor key={project ?? "sim"} />
          </Suspense>
        )}
      </React.Fragment>
      {picker && registry.data && (
        <Dialog
          id="workspace-picker"
          title="切换工作区"
          onClose={() => setPicker(false)}
          className="workspace-dialog"
        >
          <WorkspacePicker
            data={registry.data}
            current={id}
            onSelect={(v) => (v === id ? setPicker(false) : select(v, false))}
          />
        </Dialog>
      )}
    </WorkbenchContext.Provider>
  );
}
const router = createBrowserRouter([{ path: "*", element: <App /> }]);
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
