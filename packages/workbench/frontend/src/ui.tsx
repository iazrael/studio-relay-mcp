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
