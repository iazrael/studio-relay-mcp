import { createContext, useContext, useEffect, type ReactNode } from "react";
import { type Scope } from "./scope";
export const WorkbenchContext = createContext<{
  scope: Scope;
  project: string | null;
  registerGuard: (guard: () => string | null) => () => void;
} | null>(null);
export const useWorkbench = () => {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw Error("Missing scope");
  return ctx;
};
export function useGuard(fn: () => string | null) {
  const { registerGuard } = useWorkbench();
  useEffect(() => registerGuard(fn), [registerGuard, fn]);
}
export function guardedLink(
  e: React.MouseEvent<HTMLAnchorElement>,
  href: string,
  navigate: (p: string) => void,
) {
  if (
    !e.defaultPrevented &&
    e.button === 0 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey
  ) {
    e.preventDefault();
    navigate(href);
  }
}
export type Children = { children: ReactNode };
