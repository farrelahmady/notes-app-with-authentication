export const NOTE_FORM_MESSAGES = {
  titleRequired: "Judul wajib diisi.",
  titleNul: "Judul tidak boleh mengandung karakter NUL.",
  contentInvalidType: "Isi catatan harus berupa teks.",
  contentNul: "Isi catatan tidak boleh mengandung karakter NUL.",
  validationSummary:
    "Data yang Anda masukkan belum valid. Periksa kembali isian formulir.",
  submitFailed: "Gagal menyimpan catatan. Silakan coba lagi.",
} as const;

export interface NoteFormValues {
  title: string;
  content: string;
}

export interface NoteWritePayload {
  title: string;
  content: string;
}

export interface NoteFieldErrors {
  title?: string;
  content?: string;
}

const NUL_CHARACTER = "\u0000";

/**
 * Validasi judul sesuai kontrak NoteWriteRequest: wajib ada, di-trim sebelum
 * disimpan, dan tidak boleh kosong setelah trim. Karakter NUL ditolak.
 */
export function validateNoteTitle(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return NOTE_FORM_MESSAGES.titleRequired;
  }
  if (value.includes(NUL_CHARACTER)) {
    return NOTE_FORM_MESSAGES.titleNul;
  }
  if (value.trim().length === 0) {
    return NOTE_FORM_MESSAGES.titleRequired;
  }
  return undefined;
}

/**
 * Validasi isi sesuai kontrak: wajib berupa string dan boleh kosong. Isi tidak
 * di-trim (disimpan apa adanya), sedangkan karakter NUL tetap ditolak.
 */
export function validateNoteContent(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return NOTE_FORM_MESSAGES.contentInvalidType;
  }
  if (value.includes(NUL_CHARACTER)) {
    return NOTE_FORM_MESSAGES.contentNul;
  }
  return undefined;
}

export function validateNoteFields(
  values: Partial<NoteFormValues> | null | undefined,
): NoteFieldErrors {
  const errors: NoteFieldErrors = {};
  const titleError = validateNoteTitle(values?.title ?? "");
  if (titleError) {
    errors.title = titleError;
  }
  const contentError = validateNoteContent(values?.content ?? "");
  if (contentError) {
    errors.content = contentError;
  }
  return errors;
}

export function hasNoteFieldErrors(errors: NoteFieldErrors): boolean {
  return Boolean(errors.title || errors.content);
}

/**
 * Membentuk payload tulis yang selaras dengan NoteWriteRequest: judul di-trim,
 * isi dipertahankan verbatim. Validasi tetap dilakukan terpisah sebelum
 * payload dikirim sehingga nilai tidak valid tidak pernah menjadi request.
 */
export function toNoteWritePayload(
  values: Partial<NoteFormValues> | null | undefined,
): NoteWritePayload {
  return {
    title: typeof values?.title === "string" ? values.title.trim() : "",
    content: typeof values?.content === "string" ? values.content : "",
  };
}

export type NoteSubmissionCheck =
  | {
      valid: false;
      fieldErrors: NoteFieldErrors;
      formError: string;
      payload: null;
    }
  | {
      valid: true;
      fieldErrors: NoteFieldErrors;
      formError: null;
      payload: NoteWritePayload;
    };

/**
 * Gerbang submit form catatan. Nilai tidak valid selalu menghasilkan error
 * field + ringkasan form dan payload null sehingga pemanggil tidak mengirim
 * request.
 */
export function prepareNoteSubmission(
  values: Partial<NoteFormValues> | null | undefined,
): NoteSubmissionCheck {
  const candidate: NoteFormValues = {
    title: typeof values?.title === "string" ? values.title : "",
    content: typeof values?.content === "string" ? values.content : "",
  };
  const fieldErrors = validateNoteFields(candidate);
  if (hasNoteFieldErrors(fieldErrors)) {
    return {
      valid: false,
      fieldErrors,
      formError: NOTE_FORM_MESSAGES.validationSummary,
      payload: null,
    };
  }
  return {
    valid: true,
    fieldErrors: {},
    formError: null,
    payload: toNoteWritePayload(candidate),
  };
}
