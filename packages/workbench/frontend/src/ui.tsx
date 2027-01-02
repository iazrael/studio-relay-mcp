import { useLayoutEffect, useRef, type ReactNode } from "react";
export function Dialog({
  id,
  title,
  children,
  onClose,
  className = "native-panel",
}: {
  id: string;
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    const focus = document.activeElement as HTMLElement | null;
    d.showModal();
    return () => {
      d.close();
      focus?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      id={id}
      className={className}
      aria-labelledby={id + "-title"}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <header className="native-panel__head">
        <h2 id={id + "-title"}>{title}</h2>
        <button
          type="button"
          autoFocus
          className="modal-close"
          data-glyph="close"
          aria-label={"关闭" + title}
          onClick={onClose}
        />
      </header>
      {children}
    </dialog>
  );
}
export function BodyMode({ attrs }: { attrs: Record<string, string> }) {
  useLayoutEffect(() => {
    const prev = Object.entries(attrs).map(([key, value]) => {
      const old = document.body.getAttribute(key);
      document.body.setAttribute(key, value);
      return [key, old] as const;
    });
    return () => {
      for (const [key, old] of prev)
        old === null
          ? document.body.removeAttribute(key)
          : document.body.setAttribute(key, old);
    };
  }, [JSON.stringify(attrs)]);
  return null;
}
export function State({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <div className="state-block state-block--quiet">
      <p className="state-block__head">{title}</p>
      {detail && <p className="state-block__detail">{detail}</p>}
      {action}
    </div>
  );
}

/** Responsive modal pane keeps its real media nodes mounted when the viewport
 * crosses the desktop breakpoint, while making covered controls unreachable on
 * the phone. Nested native dialogs retain their own focus and Escape behavior. */
export function useMobilePane(
  id: string,
  active: boolean,
  close: () => void,
  underlying: string,
) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    if (!active) return;
    const pane = document.getElementById(id),
      mq = matchMedia("(min-width:1120px)");
    if (!pane) return;
    const opener = document.activeElement as HTMLElement | null;
    const backgrounds = [...document.querySelectorAll<HTMLElement>(underlying)];
    const prior = backgrounds.map((n) => n.inert);
    const sync = () => {
      const modal = !mq.matches;
      backgrounds.forEach((n, i) => (n.inert = modal || prior[i]));
      if (modal) {
        pane.setAttribute("role", "dialog");
        pane.setAttribute("aria-modal", "true");
        pane
          .querySelector<HTMLElement>("button")
          ?.focus({ preventScroll: true });
      } else {
        pane.removeAttribute("role");
        pane.removeAttribute("aria-modal");
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (mq.matches || document.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [
        ...pane.querySelectorAll<HTMLElement>(
          'button:not(:disabled),a[href],audio[controls],video[controls],summary,[tabindex="0"]',
        ),
      ].filter((n) => n.getClientRects().length > 0 && !n.closest("[hidden]"));
      const first = focusable[0],
        last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first && last) {
        event.preventDefault();
        last.focus();
      }
      if (!event.shiftKey && document.activeElement === last && first) {
        event.preventDefault();
        first.focus();
      }
    };
    sync();
    mq.addEventListener("change", sync);
    document.addEventListener("keydown", keydown);
    return () => {
      mq.removeEventListener("change", sync);
      document.removeEventListener("keydown", keydown);
      backgrounds.forEach((n, i) => (n.inert = prior[i]));
      pane.removeAttribute("role");
      pane.removeAttribute("aria-modal");
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [id, active, underlying]);
}
