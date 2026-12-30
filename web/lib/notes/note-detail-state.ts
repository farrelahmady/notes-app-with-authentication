import type { Note } from "../api/types.ts";
import type { MappedNoteError } from "./note-errors.ts";

export type NoteDetailPhase =
  | "guard-check"
  | "loading"
  | "detail"
  | "not-found"
  | "error"
  | "unauthorized"
  | "deleted";

export type NoteDeletePhase = "idle" | "deleting" | "error";

export interface NoteDetailState {
  phase: NoteDetailPhase;
  userId: string | null;
  noteId: string;
  note: Note | null;
  error: MappedNoteError | null;
  deletePhase: NoteDeletePhase;
  deleteError: MappedNoteError | null;
  requestId: number;
}

export type NoteDetailAction =
  | { type: "RESET"; userId: string | null; noteId: string }
  | { type: "LOAD_START"; requestId: number }
  | { type: "LOAD_SUCCESS"; requestId: number; note: Note }
  | { type: "LOAD_NOT_FOUND"; requestId: number }
  | { type: "LOAD_ERROR"; requestId: number; error: MappedNoteError }
  | {
      type: "LOAD_UNAUTHORIZED";
      requestId: number;
      error: MappedNoteError;
    }
  | { type: "DELETE_START" }
  | { type: "DELETE_ERROR"; error: MappedNoteError }
  | { type: "DELETE_CLEAR_ERROR" }
  | { type: "DELETE_SUCCESS" }
  | { type: "DELETE_NOT_FOUND" }
  | { type: "DELETE_UNAUTHORIZED"; error: MappedNoteError };

export function createInitialNoteDetailState(
  noteId: string,
  userId: string | null = null,
): NoteDetailState {
  return {
    phase: "guard-check",
    userId,
    noteId,
    note: null,
    error: null,
    deletePhase: "idle",
    deleteError: null,
    requestId: 0,
  };
}

/**
 * State machine halaman detail catatan. Data catatan hanya disimpan untuk fase
 * detail; 404 selalu menghapus note dan error sehingga UI generik tidak bisa
 * membocorkan data lama. Operasi delete berjalan paralel terhadap fase detail
 * dan tidak pernah mengubah catatan menjadi terhapus sebelum respons sukses.
 */
export function noteDetailReducer(
  state: NoteDetailState,
  action: NoteDetailAction,
): NoteDetailState {
  switch (action.type) {
    case "RESET":
      return createInitialNoteDetailState(action.noteId, action.userId);
    case "LOAD_START":
      return {
        ...state,
        phase: "loading",
        requestId: action.requestId,
        note: null,
        error: null,
        deletePhase: "idle",
        deleteError: null,
      };
    case "LOAD_SUCCESS":
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "detail",
        note: action.note,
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
        error: null,
        deletePhase: "idle",
        deleteError: null,
      };
    case "LOAD_ERROR":
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "error",
        note: null,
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
        error: action.error,
        deletePhase: "idle",
        deleteError: null,
      };
    case "DELETE_START":
      if (state.phase !== "detail" || !state.note) {
        return state;
      }
      return {
        ...state,
        deletePhase: "deleting",
        deleteError: null,
      };
    case "DELETE_ERROR":
      if (state.phase !== "detail" || state.deletePhase !== "deleting") {
        return state;
      }
      return {
        ...state,
        deletePhase: "error",
        deleteError: action.error,
      };
    case "DELETE_CLEAR_ERROR":
      if (state.deletePhase !== "error") {
        return state;
      }
      return {
        ...state,
        deletePhase: "idle",
        deleteError: null,
      };
    case "DELETE_SUCCESS":
      if (state.phase !== "detail" || state.deletePhase !== "deleting") {
        return state;
      }
      return {
        ...state,
        phase: "deleted",
        note: null,
        error: null,
        deletePhase: "idle",
        deleteError: null,
      };
    case "DELETE_NOT_FOUND":
      if (state.phase !== "detail" || state.deletePhase !== "deleting") {
        return state;
      }
      return {
        ...state,
        phase: "not-found",
        note: null,
        error: null,
        deletePhase: "idle",
        deleteError: null,
      };
    case "DELETE_UNAUTHORIZED":
      if (state.deletePhase !== "deleting") {
        return state;
      }
      return {
        ...state,
        phase: "unauthorized",
        note: null,
        error: action.error,
        deletePhase: "idle",
        deleteError: null,
      };
    default:
      return state;
  }
}
