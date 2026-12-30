import { login as loginAccount } from "../api/auth.ts";
import { isApiError } from "../api/errors.ts";
import {
  AUTH_MESSAGES,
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

function hasValidationField(
  details: unknown,
  field: "email" | "password",
): boolean {
  if (!Array.isArray(details)) {
    return false;
  }
  return details.some(
    (detail) =>
      typeof detail === "object" &&
      detail !== null &&
      "field" in detail &&
      (detail as { field?: unknown }).field === field,
  );
}

/**
 * Memetakan error login ke pesan UI yang aman: 400 validasi, 401 selalu satu
 * pesan generik tanpa membedakan email tidak terdaftar dari password salah,
 * dan 5xx/network menjadi pesan umum. Pesan mentah server tidak pernah
 * ditampilkan ulang.
 */
export function mapLoginError(error: unknown): LoginErrorMapping {
  if (isApiError(error)) {
    if (error.status === 400) {
      const fieldErrors: AuthFieldErrors = {};
      if (hasValidationField(error.details, "email")) {
        fieldErrors.email = AUTH_MESSAGES.emailInvalid;
      }
      if (hasValidationField(error.details, "password")) {
        fieldErrors.password = AUTH_MESSAGES.passwordTooShort;
      }
      return {
        fieldErrors,
        formError: AUTH_MESSAGES.validationSummary,
      };
    }
    if (error.status === 401) {
      return {
        fieldErrors: {},
        formError: AUTH_MESSAGES.invalidCredentials,
      };
    }
  }
  return {
    fieldErrors: {},
    formError: AUTH_MESSAGES.loginFailed,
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
