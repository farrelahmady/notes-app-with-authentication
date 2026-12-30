import { login as loginAccount } from "../api/auth.ts";
import { isApiError } from "../api/errors.ts";
import { mapError } from "../errors.ts";
import {
  hasFieldErrors,
  validateLoginFields,
  type AuthFieldErrors,
  type AuthFormValues,
} from "./form-validation.ts";
import { resolvePostLoginDestination } from "./redirect.ts";

export interface LoginErrorMapping {
  fieldErrors: AuthFieldErrors;
  formError: string;
}

/**
 * Memetakan error login ke pesan UI yang aman melalui modul pemetaan tunggal:
 * 400 validasi field/form, 401 INVALID_CREDENTIALS satu pesan generik tanpa
 * membedakan email tidak terdaftar dari password salah dan tanpa redirect,
 * serta 5xx/network/non-envelope menjadi pesan umum. Pesan mentah server tidak
 * pernah ditampilkan ulang.
 */
export function mapLoginError(error: unknown): LoginErrorMapping {
  const mapped = isApiError(error)
    ? mapError(error.status, error.code, error.details, "login")
    : mapError(0, "UNKNOWN_ERROR", undefined, "login");
  const fieldErrors: AuthFieldErrors = {};
  if (mapped.fieldErrors.email) {
    fieldErrors.email = mapped.fieldErrors.email;
  }
  if (mapped.fieldErrors.password) {
    fieldErrors.password = mapped.fieldErrors.password;
  }
  return {
    fieldErrors,
    formError: mapped.message,
  };
}

export type SubmitLoginResult =
  | {
      kind: "redirect";
      destination: string;
    }
  | {
      kind: "validation-error";
      fieldErrors: AuthFieldErrors;
      formError?: string;
    }
  | {
      kind: "submit-error";
      fieldErrors: AuthFieldErrors;
      formError: string;
    };

export interface SubmitLoginOptions {
  values: AuthFormValues;
  next?: string | null;
  navigate?: (destination: string) => void;
  loginFn?: typeof loginAccount;
}

/**
 * Alur submit login: validasi lokal -> POST login lewat klien terpusat
 * (mode auth none sehingga 401 tidak memicu session-expired) -> redirect ke
 * next relatif same-origin tersanitasi atau /notes. Password hanya berada di
 * body JSON dan tidak pernah masuk URL, storage, atau log.
 */
export async function submitLogin(
  options: SubmitLoginOptions,
): Promise<SubmitLoginResult> {
  const fieldErrors = validateLoginFields(options.values);
  if (hasFieldErrors(fieldErrors)) {
    return { kind: "validation-error", fieldErrors };
  }

  const runLogin = options.loginFn ?? loginAccount;
  try {
    await runLogin({
      email: options.values.email.trim(),
      password: options.values.password,
    });
  } catch (error) {
    const mapped = mapLoginError(error);
    return {
      kind: "submit-error",
      fieldErrors: mapped.fieldErrors,
      formError: mapped.formError,
    };
  }

  const destination = resolvePostLoginDestination(options.next ?? undefined);
  options.navigate?.(destination);
  return { kind: "redirect", destination };
}
