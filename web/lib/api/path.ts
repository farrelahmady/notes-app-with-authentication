export const API_V1_PREFIX = "/api/v1";

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

export class ApiPathError extends Error {
  constructor(message = "Path API tidak valid.") {
    super(message);
    this.name = "ApiPathError";
  }
}

/**
 * Memvalidasi path relatif terhadap /api/v1. Path absolut, protocol-relative,
 * backslash, control character, dan segmen traversal ditolak.
 */
export function assertSafeApiPath(path: string): string {
  if (typeof path !== "string" || path.length === 0) {
    throw new ApiPathError();
  }
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new ApiPathError();
  }
  if (CONTROL_CHARACTERS.test(path) || path.includes("\\")) {
    throw new ApiPathError();
  }
  if (path.includes("#")) {
    throw new ApiPathError();
  }

  const queryIndex = path.indexOf("?");
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex);
  if (pathname.includes("//")) {
    throw new ApiPathError();
  }

  const segments = pathname.slice(1).split("/");
  if (
    segments.length === 0 ||
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    throw new ApiPathError();
  }

  return path;
}

export type QueryInput =
  | string
  | URLSearchParams
  | Record<string, string | number | boolean | null | undefined>;

export function appendQuery(path: string, query?: QueryInput): string {
  const safePath = assertSafeApiPath(path);
  if (query === undefined) {
    return safePath;
  }

  let queryString: string;
  if (typeof query === "string") {
    queryString = query.startsWith("?") ? query.slice(1) : query;
  } else if (query instanceof URLSearchParams) {
    queryString = query.toString();
  } else {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        params.append(key, String(value));
      }
    }
    queryString = params.toString();
  }

  if (!queryString) {
    return safePath;
  }

  return `${safePath}${safePath.includes("?") ? "&" : "?"}${queryString}`;
}
