/** All long-lived effects belong to a single mounted editing surface. Network
 * writes retain their original immutable scope; only GETs are aborted on leave. */
export function createLifecycle() {
  let writes = 0;
  const ctrl = new AbortController(),
    cleanups = new Set<() => void>();
  const cleanup = (f: () => void) => {
    cleanups.add(f);
    return f;
  };
  const alive =
    (f: Function) =>
    (...args: unknown[]) => {
      if (!ctrl.signal.aborted) f(...args);
    };
  return {
    signal: ctrl.signal,
    get pendingWrites() {
      return writes;
    },
    listen(
      target: EventTarget,
      type: string,
      listener: EventListener,
      opts?: boolean | AddEventListenerOptions,
    ) {
      target.addEventListener(type, listener, opts);
      cleanup(() => target.removeEventListener(type, listener, opts));
    },
    observeMutation(cb: MutationCallback) {
      const observer = new MutationObserver(cb);
      cleanup(() => observer.disconnect());
      return observer;
    },
    observeResize(cb: ResizeObserverCallback) {
      const observer = new ResizeObserver(cb);
      cleanup(() => observer.disconnect());
      return observer;
    },
    observePerformance(cb: PerformanceObserverCallback) {
      const observer = new PerformanceObserver(cb);
      cleanup(() => observer.disconnect());
      return observer;
    },
    setTimeout(cb: Function, ms?: number) {
      let drop: () => void;
      const id = window.setTimeout((...args: unknown[]) => {
        cleanups.delete(drop);
        alive(cb)(...args);
      }, ms);
      drop = cleanup(() => clearTimeout(id));
      return id;
    },
    setInterval(cb: Function, ms?: number) {
      const id = window.setInterval(alive(cb), ms);
      cleanup(() => clearInterval(id));
      return id;
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      let drop: () => void;
      const id = window.requestAnimationFrame((t) => {
        cleanups.delete(drop);
        alive(cb)(t);
      });
      drop = cleanup(() => cancelAnimationFrame(id));
      return id;
    },
    async fetch(url: string, options?: RequestInit) {
      if (ctrl.signal.aborted)
        throw new DOMException("Route disposed", "AbortError");
      const method = options?.method ?? "GET";
      const signal =
        method === "GET"
          ? options?.signal
            ? AbortSignal.any([options.signal, ctrl.signal])
            : ctrl.signal
          : options?.signal;
      if (method !== "GET") writes++;
      try {
        const response = await fetch(url, { ...options, signal });
        if (ctrl.signal.aborted)
          throw new DOMException("Route disposed", "AbortError");
        return response;
      } finally {
        if (method !== "GET") writes--;
      }
    },
    dispose() {
      ctrl.abort();
      for (const f of cleanups) {
        try {
          f();
        } catch {}
      }
      cleanups.clear();
    },
  };
}
