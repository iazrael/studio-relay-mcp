export class ApiError extends Error {
  constructor(
    public status: number,
    public body: Record<string, unknown>,
  ) {
    super(String(body.error ?? "请求失败（HTTP " + status + "）"));
  }
}
export const scopeFor = (id: string | null) => {
  const url = (value: string) => {
    const next = new URL(value, location.origin);
    if (next.origin !== location.origin || !id) return value;
    if (
      next.searchParams.has("workspace") &&
      next.searchParams.get("workspace") !== id
    )
      throw Error("链接与当前工作区不一致。");
    next.searchParams.set("workspace", id);
    return next.pathname + next.search + next.hash;
  };
  const json = async (path: string, options?: RequestInit) => {
    const response = await fetch(url(path), options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, body);
    return body;
  };
  return {
    id,
    url,
    json,
    media: (path: string, mode?: "proxy" | "thumb") => {
      const next = new URL(url(path), location.origin);
      if (mode && next.pathname.startsWith("/media/"))
        next.searchParams.set("preview", mode);
      return next.pathname + next.search + next.hash;
    },
  };
};
export type Scope = ReturnType<typeof scopeFor>;
export const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
export const lightPreview = () =>
  !!document.querySelector('meta[name="light-preview"]');
export const projectPath = (
  id: string | null,
  route = "/storyboard.html",
  hash = "",
) => route + (id ? "?project=" + encodeURIComponent(id) : "") + hash;
