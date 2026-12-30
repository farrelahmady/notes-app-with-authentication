export interface ApiMeta {
  requestId?: string;
}

export interface ApiSuccess<T> {
  data: T;
  meta?: ApiMeta;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, string>;
  requestId?: string;
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

export interface UserPublic {
  id: string;
  email: string;
}

export type SessionUser = UserPublic;

export interface Note {
  id: string;
  user_id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface NoteWriteRequest {
  title: string;
  content: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export type RegisterResponse = ApiSuccess<UserPublic>;
export type LoginResponse = ApiSuccess<UserPublic>;
export type SessionResponse = ApiSuccess<SessionUser>;
export type LogoutResponse = ApiSuccess<null>;

export type AuthMode = "none" | "session" | "logout";

export type SessionCheckResult =
  | { status: "authenticated"; user: SessionUser }
  | { status: "unauthenticated"; reason: "missing_cookie" | "invalid" }
  | { status: "unavailable"; reason: "network" | "timeout" | "upstream" };
