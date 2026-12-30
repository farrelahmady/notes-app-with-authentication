export function usePathname() {
  return globalThis.__authTestPathname ?? "/notes";
}

export function useSearchParams() {
  return new URLSearchParams(globalThis.__authTestSearch ?? "");
}

export function useRouter() {
  return {
    replace(destination) {
      globalThis.__authTestNavigations ??= [];
      globalThis.__authTestNavigations.push({ type: "replace", destination });
    },
    push(destination) {
      globalThis.__authTestNavigations ??= [];
      globalThis.__authTestNavigations.push({ type: "push", destination });
    },
    refresh() {
      globalThis.__authTestRefreshes = (globalThis.__authTestRefreshes ?? 0) + 1;
    },
    back() {},
    forward() {},
    prefetch() {},
  };
}

export function redirect(destination) {
  const error = new Error(`NEXT_REDIRECT:${destination}`);
  error.digest = `NEXT_REDIRECT;replace;${destination};307;`;
  error.destination = destination;
  throw error;
}

export function notFound() {
  throw new Error("NEXT_NOT_FOUND");
}
