import { useLayoutEffect, useRef } from "react";
import { useWorkbench } from "../context";
import { createLifecycle } from "../editor/lifecycle";
import { makeBrowser } from "../editor/browser.mjs";
import { makePlaybackDiagnostics } from "../editor/playback-diagnostics.mjs";
/** Reuse the existing local playback flight recorder. A source change captures
 * the current position, tears down the old decoder and never auto-plays. */
export function NativeMedia({
  kind,
  src,
  surface,
  onError,
}: {
  kind: "video" | "audio";
  src: string;
  surface: "asset" | "task";
  onError: () => void;
}) {
  const { scope } = useWorkbench(),
    host = useRef<HTMLDivElement>(null),
    media = useRef<HTMLMediaElement | null>(null),
    report = useRef<HTMLDivElement>(null),
    position = useRef(0);
  useLayoutEffect(() => {
    const root = host.current!,
      node = media.current!,
      life = createLifecycle(),
      libs = { browser: makeBrowser(root, scope, life, {}) };
    const diag = makePlaybackDiagnostics(root, scope, life, libs);
    node.src = diag.watch(node, src, kind, surface, undefined);
    const restore = () => {
      if (position.current > 0 && Number.isFinite(node.duration))
        node.currentTime = Math.min(position.current, node.duration);
    };
    node.addEventListener("loadedmetadata", restore, { once: true });
    report.current?.replaceChildren(diag.reportControls());
    const controls = report.current;
    return () => {
      position.current = node.currentTime;
      node.removeEventListener("loadedmetadata", restore);
      diag.releaseObservedMedia(node);
      life.dispose();
      controls?.replaceChildren();
    };
  }, [src, kind, scope, surface]);
  return (
    <div className="native-media" ref={host}>
      {kind === "video" ? (
        <video
          ref={(n) => {
            media.current = n;
          }}
          controls
          playsInline
          preload="metadata"
          onError={onError}
        />
      ) : (
        <audio
          ref={(n) => {
            media.current = n;
          }}
          controls
          preload="metadata"
          onError={onError}
        />
      )}
      <div ref={report} />
    </div>
  );
}
