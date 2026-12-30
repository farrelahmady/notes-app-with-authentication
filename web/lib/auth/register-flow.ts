import { register as registerAccount } from "../api/auth.ts";
import { checkSession } from "../api/auth.ts";
import { isApiError } from "../api/errors.ts";
import type { SessionCheckResult } from "../api/types.ts";
import {
  AUTH_MESSAGES,
  hasFieldErrors,
  validateRegisterFields,
  type AuthFieldErrors,
  type AuthFormValues,
} from "./form-validation.ts";
import { buildLoginUrl, sanitizeNextPath } from "./redirect.ts";

export interface RegisterErrorMapping {
  fieldErrors: AuthFieldErrors;
  formError: string;
}

function hasValidationField(details: unknown, field: "email" | "password"): boolean {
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
 * Memetakan error register ke pesan UI yang aman: 400 validasi, 409 email
 * sudah terdaftar, 5xx/network pesan umum. Pesan server mentah/HTML tidak
 * pernah ditampilkan karena teks ditentukan di sisi klien.
 */
export function mapRegisterError(error: unknown): RegisterErrorMapping {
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
    if (error.status === 409) {
      return {
        fieldErrors: { email: AUTH_MESSAGES.emailTaken },
        formError: AUTH_MESSAGES.emailTaken,
      };
    }
  }
  return {
    fieldErrors: {},
    formError: AUTH_MESSAGES.registrationFailed,
  };
}

export type SubmitRegistrationResult =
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

export interface SubmitRegistrationOptions {
  values: AuthFormValues;
  next?: string | null;
  navigate?: (destination: string) => void;
  registerFn?: typeof registerAccount;
  checkSessionFn?: () => Promise<SessionCheckResult>;
}

/**
 * Alur submit registrasi: validasi lokal -> POST register lewat klien
 * terpusat -> cek status sesi -> redirect ke next aman atau /login dengan
 * notice registered dan next yang tetap tersanitasi. Password hanya ada di
 * argumen/body JSON dan tidak pernah masuk URL, storage, atau log.
 */
export async function submitRegistration(
  options: SubmitRegistrationOptions,
): Promise<SubmitRegistrationResult> {
  const fieldErrors = validateRegisterFields(options.values);
  if (hasFieldErrors(fieldErrors)) {
    return { kind: "validation-error", fieldErrors };
  }

  const runRegister = options.registerFn ?? registerAccount;
  const runCheckSession = options.checkSessionFn ?? checkSession;

  try {
    await runRegister({
      email: options.values.email.trim(),
      password: options.values.password,
    });
  } catch (error) {
    const mapped = mapRegisterError(error);
    return {
      kind: "submit-error",
      fieldErrors: mapped.fieldErrors,
      formError: mapped.formError,
    };
  }

  let session: SessionCheckResult;
  try {
    session = await runCheckSession();
  } catch {
    session = { status: "unavailable", reason: "upstream" };
  }

  const safeNext = sanitizeNextPath(options.next ?? undefined);
  const destination =
    session.status === "authenticated"
      ? safeNext
      : buildLoginUrl({ next: safeNext, reason: "registered" });

  options.navigate?.(destination);
  return { kind: "redirect", destination };
}
