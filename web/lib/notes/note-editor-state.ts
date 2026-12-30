import type { Note } from "../api/types.ts";
import type { MappedNoteError } from "./note-errors.ts";
import type { NoteFieldErrors, NoteFormValues } from "./note-form-validation.ts";

export type NoteEditorMode = "create" | "edit";

export type NoteEditorPhase =
  | "guard-check"
  | "loading"
  | "ready"
  | "not-found"
  | "error"
  | "unauthorized";

export type NoteEditorSubmitPhase = "idle" | "submitting" | "error" | "success";

export interface NoteEditorState {
  mode: NoteEditorMode;
  userId: string | null;
  noteId: string | null;
  phase: NoteEditorPhase;
  note: Note | null;
  initialValues: NoteFormValues;
  fieldErrors: NoteFieldErrors;
  formError: string | null;
  submitPhase: NoteEditorSubmitPhase;
  submitError: MappedNoteError | null;
  error: MappedNoteError | null;
  requestId: number;
}

export type NoteEditorAction =
  | {
      type: "RESET";
      mode: NoteEditorMode;
      noteId: string | null;
      userId: string | null;
    }
  | { type: "LOAD_START"; requestId: number }
  | { type: "LOAD_SUCCESS"; requestId: number; note: Note }
  | { type: "LOAD_NOT_FOUND"; requestId: number }
  | { type: "LOAD_ERROR"; requestId: number; error: MappedNoteError }
  | { type: "LOAD_UNAUTHORIZED"; requestId: number; error: MappedNoteError }
  | { type: "SUBMIT_START" }
  | {
      type: "SUBMIT_VALIDATION";
      fieldErrors: NoteFieldErrors;
      formError: string;
    }
  | { type: "SUBMIT_ERROR"; error: MappedNoteError; formError: string }
  | { type: "SUBMIT_NOT_FOUND" }
  | { type: "SUBMIT_UNAUTHORIZED"; error: MappedNoteError }
  | { type: "SUBMIT_SUCCESS"; note: Note }
  | { type: "CLEAR_SUBMIT_ERRORS" };

export function noteFormValuesFromNote(
  note: Note | null | undefined,
): NoteFormValues {
  return {
    title: note?.title ?? "",
    content: note?.content ?? "",
  };
}

/**
 * State awal editor catatan. Mode create tidak membutuhkan fetch data awal
 * sehingga langsung siap setelah session guard lolos; mode edit menunggu
 * pemuatan catatan dari server dan tidak pernah merender form sebelum data
 * server tersedia.
 */
export function createInitialNoteEditorState(
  mode: NoteEditorMode,
  noteId: string | null = null,
  userId: string | null = null,
): NoteEditorState {
  return {
    mode,
    userId,
    noteId: mode === "edit" ? noteId : null,
    phase: mode === "create" ? "ready" : "guard-check",
    note: null,
    initialValues: { title: "", content: "" },
    fieldErrors: {},
    formError: null,
    submitPhase: "idle",
    submitError: null,
    error: null,
    requestId: 0,
  };
}

/**
 * State machine halaman buat/ubah catatan. Fase baca (loading/ready/not-found/
 * error/unauthorized) eksklusif dengan data server; error submit 400/5xx/
 * jaringan mempertahankan catatan awal dan nilai form lokal pengguna. 404
 * selalu membersihkan seluruh data catatan agar state generik tidak membocorkan
 * data lama.
 */
export function noteEditorReducer(
  state: NoteEditorState,
  action: NoteEditorAction,
): NoteEditorState {
  switch (action.type) {
    case "RESET":
      return createInitialNoteEditorState(
        action.mode,
        action.noteId,
        action.userId,
      );
    case "LOAD_START":
      return {
        ...state,
        phase: "loading",
        requestId: action.requestId,
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: null,
      };
    case "LOAD_SUCCESS":
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "ready",
        note: action.note,
        initialValues: noteFormValuesFromNote(action.note),
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: null,
      };
    case "LOAD_NOT_FOUND":
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "not-found",
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: null,
      };
    case "LOAD_ERROR":
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "error",
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: action.error,
      };
    case "LOAD_UNAUTHORIZED":
      if (action.requestId !== state.requestId) {
        return state;
      }
      return {
        ...state,
        phase: "unauthorized",
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: action.error,
      };
    case "SUBMIT_START":
      if (state.phase !== "ready" || state.submitPhase === "submitting") {
        return state;
      }
      return {
        ...state,
        fieldErrors: {},
        formError: null,
        submitPhase: "submitting",
        submitError: null,
      };
    case "SUBMIT_VALIDATION":
      if (state.phase !== "ready" || state.submitPhase === "success") {
        return state;
      }
      return {
        ...state,
        fieldErrors: action.fieldErrors,
        formError: action.formError,
        submitPhase: "idle",
        submitError: null,
      };
    case "SUBMIT_ERROR":
      if (state.phase !== "ready" || state.submitPhase !== "submitting") {
        return state;
      }
      return {
        ...state,
        fieldErrors: {},
        formError: action.formError,
        submitPhase: "error",
        submitError: action.error,
      };
    case "SUBMIT_NOT_FOUND":
      if (state.phase !== "ready" || state.submitPhase !== "submitting") {
        return state;
      }
      return {
        ...state,
        phase: "not-found",
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: null,
      };
    case "SUBMIT_UNAUTHORIZED":
      if (state.phase !== "ready") {
        return state;
      }
      return {
        ...state,
        phase: "unauthorized",
        note: null,
        initialValues: { title: "", content: "" },
        fieldErrors: {},
        formError: null,
        submitPhase: "idle",
        submitError: null,
        error: action.error,
      };
    case "SUBMIT_SUCCESS":
      if (state.phase !== "ready" || state.submitPhase !== "submitting") {
        return state;
      }
      return {
        ...state,
        note: action.note,
        initialValues: noteFormValuesFromNote(action.note),
        fieldErrors: {},
        formError: null,
        submitPhase: "success",
        submitError: null,
        error: null,
      };
    case "CLEAR_SUBMIT_ERRORS":
      if (
        !state.formError &&
        !state.submitError &&
        !state.fieldErrors.title &&
        !state.fieldErrors.content &&
        state.submitPhase !== "error"
      ) {
        return state;
      }
      return {
        ...state,
        fieldErrors: {},
        formError: null,
        submitPhase: state.submitPhase === "error" ? "idle" : state.submitPhase,
        submitError: null,
      };
    default:
      return state;
  }
}
