import { logout as logoutAccount } from "../api/auth.ts";
import { fullNavigate } from "./browser-navigation.ts";
import { AUTH_MESSAGES } from "./form-validation.ts";

export const LOGOUT_NOTICE_PATH = "/login";
export const LOGOUT_ERROR_MESSAGE = AUTH_MESSAGES.logoutFailed;

export type SubmitLogoutResult =
  | {
      kind: "logged-out";
      destination: string;
    }
  | {
      kind: "error";
      message: string;
    };

export interface SubmitLogoutOptions {
  logoutFn?: () => Promise<void>;
  clearSession?: () => void;
  navigate?: (destination: string) => void;
}

/**
 * Semua kegagalan logout (5xx, network, atau error lain) dipetakan ke pesan
 * tetap yang aman dan dapat dicoba lagi. Pesan mentah server/HTML/stack trace
 * tidak pernah ditampilkan.
 */
export function mapLogoutError(_error: unknown): string {
  return LOGOUT_ERROR_MESSAGE;
}

/**
 * Alur logout: panggil endpoint logout lewat klien terpusat (mode auth
 * `logout`, sehingga 2xx maupun 401 dianggap mengakhiri sesi). Pada sukses,
 * state sesi/catatan dibersihkan lebih dulu agar konten terproteksi langsung
 * unmount, lalu navigasi penuh ke /login. Pada kegagalan state dipertahankan
 * dan error dapat dicoba lagi tanpa mengklaim logout berhasil.
 */
export async function submitLogout(
  options: SubmitLogoutOptions = {},
): Promise<SubmitLogoutResult> {
  const runLogout = options.logoutFn ?? logoutAccount;
  const navigate = options.navigate ?? fullNavigate;

  try {
    await runLogout();
  } catch (error) {
    return {
      kind: "error",
      message: mapLogoutError(error),
    };
  }

  options.clearSession?.();
  const destination = LOGOUT_NOTICE_PATH;
  navigate(destination);
  return { kind: "logged-out", destination };
}
