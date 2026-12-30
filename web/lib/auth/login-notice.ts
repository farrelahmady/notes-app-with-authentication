import { firstSearchParam } from "./auth-page.ts";
import { LOGIN_REASONS, type LoginReason } from "./redirect.ts";

export type LoginNoticeTone = "info" | "success" | "warning" | "error";

export interface LoginNotice {
  kind: LoginReason;
  message: string;
  tone: LoginNoticeTone;
  role: "status" | "alert";
}

/**
 * Teks notice login adalah konstanta tetap di sisi server. Nilai query
 * parameter hanya dipakai sebagai kunci untuk memilih salah satu teks ini dan
 * tidak pernah direfleksikan sebagai HTML/teks mentah.
 */
const LOGIN_NOTICES: Record<LoginReason, Omit<LoginNotice, "kind">> = {
  registered: {
    message: "Registrasi berhasil. Silakan masuk dengan akun baru Anda.",
    tone: "success",
    role: "status",
  },
  logged_out: {
    message: "Anda telah keluar. Silakan masuk kembali untuk melanjutkan.",
    tone: "success",
    role: "status",
  },
  session: {
    message:
      "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
    tone: "warning",
    role: "alert",
  },
  expired: {
    message: "Sesi Anda telah berakhir. Silakan masuk kembali.",
    tone: "warning",
    role: "alert",
  },
  session_expired: {
    message: "Sesi Anda telah berakhir. Silakan masuk kembali.",
    tone: "warning",
    role: "alert",
  },
  session_required: {
    message: "Silakan masuk untuk mengakses halaman tersebut.",
    tone: "info",
    role: "status",
  },
  session_unavailable: {
    message:
      "Status sesi belum dapat diverifikasi saat ini. Silakan coba masuk kembali.",
    tone: "warning",
    role: "alert",
  },
};

function isLoginReason(value: unknown): value is LoginReason {
  return (
    typeof value === "string" &&
    (LOGIN_REASONS as readonly string[]).includes(value)
  );
}

function isTruthyFlag(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  return value === "" || value === "1" || value.toLowerCase() === "true";
}

export function getLoginNotice(kind: LoginReason): LoginNotice {
  return { kind, ...LOGIN_NOTICES[kind] };
}

/**
 * Resolusi notice login dari `reason` (kanonik), `status`, atau flag boolean
 * seperti `?logged_out=1`. Nilai tak dikenal diabaikan tanpa error dan tanpa
 * pernah ditampilkan ke pengguna.
 */
export function resolveLoginNotice(
  params?: Record<string, string | string[] | undefined>,
): LoginNotice | null {
  if (!params) {
    return null;
  }
  const reason = firstSearchParam(params.reason);
  if (isLoginReason(reason)) {
    return getLoginNotice(reason);
  }
  const status = firstSearchParam(params.status);
  if (isLoginReason(status)) {
    return getLoginNotice(status);
  }
  for (const kind of LOGIN_REASONS) {
    if (isTruthyFlag(firstSearchParam(params[kind]))) {
      return getLoginNotice(kind);
    }
  }
  return null;
}
