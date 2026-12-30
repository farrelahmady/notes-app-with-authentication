export async function headers() {
  return new Headers(globalThis.__authTestRequestHeaders ?? {});
}

export async function cookies() {
  return {
    get() {
      return undefined;
    },
    getAll() {
      return [];
    },
  };
}
