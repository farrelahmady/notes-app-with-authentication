export const MIN_PASSWORD_LENGTH = 8;
export const EMAIL_MAX_LENGTH = 254;

export const AUTH_MESSAGES = {
  emailRequired: "Email wajib diisi.",
  emailInvalid: "Format email tidak valid.",
  passwordRequired: "Kata sandi wajib diisi.",
  passwordTooShort: `Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`,
  validationSummary:
    "Data yang Anda masukkan belum valid. Periksa kembali isian formulir.",
  emailTaken: "Email sudah terdaftar. Silakan gunakan email lain atau masuk.",
  registrationFailed: "Pendaftaran gagal. Silakan coba lagi.",
  invalidCredentials: "Email atau kata sandi salah. Silakan coba lagi.",
  loginFailed: "Gagal masuk. Silakan coba lagi.",
  logoutFailed: "Gagal keluar. Silakan coba lagi.",
} as const;

export interface AuthFormValues {
  email: string;
  password: string;
}

export interface AuthFieldErrors {
  email?: string;
  password?: string;
}

// Validasi dasar yang sama dengan batas minimum kontrak OpenAPI. Backend
// tetap otoritatif; validasi ini hanya mengurangi request yang jelas invalid.
const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(value: string): string | undefined {
  const email = typeof value === "string" ? value.trim() : "";
  if (email.length === 0) {
    return AUTH_MESSAGES.emailRequired;
  }
  if (email.length > EMAIL_MAX_LENGTH || !BASIC_EMAIL_PATTERN.test(email)) {
    return AUTH_MESSAGES.emailInvalid;
  }
  return undefined;
}

export function validatePassword(value: string): string | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return AUTH_MESSAGES.passwordRequired;
  }
  // Password tidak di-trim: spasi adalah bagian dari nilai rahasia.
  if (value.length < MIN_PASSWORD_LENGTH) {
    return AUTH_MESSAGES.passwordTooShort;
  }
  return undefined;
}

export function validateRegisterFields(values: Partial<AuthFormValues>): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const emailError = validateEmail(values.email ?? "");
  if (emailError) {
    errors.email = emailError;
  }
  const passwordError = validatePassword(values.password ?? "");
  if (passwordError) {
    errors.password = passwordError;
  }
  return errors;
}

export function validateLoginFields(values: Partial<AuthFormValues>): AuthFieldErrors {
  return validateRegisterFields(values);
}

export function hasFieldErrors(errors: AuthFieldErrors): boolean {
  return Boolean(errors.email || errors.password);
}
