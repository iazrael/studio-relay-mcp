import { useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useWorkbench } from "../context";
import { EditorMarkup } from "./EditorMarkup";
import { createLifecycle } from "./lifecycle";
import { makeBrowser } from "./browser.mjs";
import { makePlaybackDiagnostics } from "./playback-diagnostics.mjs";
import { makeStoryboardFirstFrame } from "./storyboard-first-frame.mjs";
import { makeStoryboardPlanning } from "./storyboard-planning.mjs";
import { makeStoryboardReadiness } from "./storyboard-readiness.mjs";
import { makeStoryboardReview } from "./storyboard-review.mjs";
import { makeStoryboardGeneration } from "./storyboard-generation.mjs";
import { makeStoryboardAi } from "./storyboard-ai.mjs";
import { makeTimelineAuthoring } from "./timeline-authoring.mjs";
import { makeTimelineEditor } from "./timeline-editor.mjs";
import { makeTimeline } from "./timeline.mjs";
import { makeStoryboard } from "./storyboard.mjs";
import css from "../styles/storyboard.css?inline";
import gen from "../styles/storyboard-generation.css?inline";
import read from "../styles/storyboard-readiness.css?inline";
import rev from "../styles/storyboard-review.css?inline";
import timeline from "../styles/timeline.css?inline";
export function Editor() {
  const { scope, registerGuard } = useWorkbench(),
    navigate = useNavigate(),
    location = useLocation(),
    ref = useRef<HTMLDivElement>(null);
  const route = location.pathname + location.search + location.hash;
  useLayoutEffect(() => {
    const host = ref.current!,
      life = createLifecycle(),
      libs: Record<string, any> = {};
    document.body.classList.add("sb-page");
    document.body.dataset.view = "list";
    for (const [key, factory] of Object.entries({
      browser: makeBrowser,
      "playback-diagnostics": makePlaybackDiagnostics,
      "storyboard-first-frame": makeStoryboardFirstFrame,
      "storyboard-planning": makeStoryboardPlanning,
      "storyboard-readiness": makeStoryboardReadiness,
      "storyboard-review": makeStoryboardReview,
      "storyboard-generation": makeStoryboardGeneration,
      "storyboard-ai": makeStoryboardAi,
      "timeline-authoring": makeTimelineAuthoring,
      "timeline-editor": makeTimelineEditor,
      timeline: makeTimeline,
    }))
      libs[key] = factory(host, scope, life, libs);
    let runtime: Awaited<ReturnType<typeof makeStoryboard>> | undefined;
    const unregister = registerGuard(() =>
      life.pendingWrites > 0
        ? "正在提交操作，请等待操作结束。"
        : (runtime?.guard() ?? null),
    );
    const handler = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const a = (event.target as Element).closest(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (
        !a ||
        (a.target && a.target !== "_self") ||
        a.hasAttribute("download")
      )
        return;
      const u = new URL(a.href);
      if (
        u.origin !== locationGlobal().origin ||
        !/^\/(?:$|(?:index|storyboard|tasks|ai)\.html$|(?:projects|editor|tasks|ai)$)/.test(
          u.pathname,
        )
      )
        return;
      event.preventDefault();
      navigate(scope.url(u.pathname + u.search + u.hash));
    };
    host.addEventListener("click", handler);
    void makeStoryboard(host, scope, life, libs)
      .then((r) => {
        if (life.signal.aborted) r?.dispose();
        else runtime = r;
      })
      .catch((err) => {
        if (!life.signal.aborted) {
          const box = document.createElement("p");
          box.role = "alert";
          box.textContent = "编辑器加载失败：" + String(err);
          host.append(box);
        }
      });
    return () => {
      unregister();
      host.removeEventListener("click", handler);
      host
        .querySelectorAll<HTMLDialogElement>("dialog[open]")
        .forEach((d) => d.close());
      runtime?.dispose();
      life.dispose();
      document.body.classList.remove("sb-page");
      delete document.body.dataset.view;
      delete document.body.dataset.normalWrite;
    };
  }, [scope, route, registerGuard, navigate]);
  return (
    <>
      <style>{css + gen + read + rev + timeline}</style>
      <div key={route} ref={ref} className="editor-surface">
        <EditorMarkup />
      </div>
    </>
  );
}
function locationGlobal() {
  return window.location;
}
