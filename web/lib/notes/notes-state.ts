import type { Note } from "../api/types.ts";
import { validateSearchQuery } from "./search.ts";

export type NotesPhase =
  | "guard-check"
  | "loading"
  | "list"
  | "empty"
  | "search-empty"
  | "error"
  | "unauthorized";

export interface NotesUiError {
  status: number;
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
  refocusSearch: boolean;
}

export interface NotesState {
  phase: NotesPhase;
  userId: string | null;
  input: string;
  activeQuery: string | null;
  lastQuery: string | null;
  notes: Note[];
  error: NotesUiError | null;
  validationError: string | null;
  requestId: number;
}

export type NotesAction =
  | { type: "RESET"; userId: string | null }
  | { type: "SET_INPUT"; value: string }
  | { type: "VALIDATION_ERROR"; message: string }
  | {
      type: "LOAD_START";
      requestId: number;
      query: string | null;
      input?: string;
    }
  | {
      type: "LOAD_SUCCESS";
      requestId: number;
      query: string | null;
      notes: Note[];
    }
  | {
      type: "LOAD_ERROR";
      requestId: number;
      query: string | null;
      error: NotesUiError;
    }
  | { type: "UNAUTHORIZED"; requestId: number };

export function createInitialNotesState(userId: string | null = null): NotesState {
  return {
    phase: "guard-check",
    userId,
    input: "",
    activeQuery: null,
    lastQuery: null,
    notes: [],
    error: null,
    validationError: null,
    requestId: 0,
  };
}

/**
 * State machine tunggal halaman /notes. Setiap hasil async membawa requestId
 * sehingga hanya respons permintaan terbaru yang boleh mengubah state.
 */
export function notesReducer(state: NotesState, action: NotesAction): NotesState {
  switch (action.type) {
    case "RESET":
      return createInitialNotesState(action.userId);
    case "SET_INPUT":
      return {
        ...state,
        input: action.value,
        validationError: validateSearchQuery(action.value),
      };
    case "VALIDATION_ERROR":
      return {
        ...state,
        validationError: action.message,
      };
    case "LOAD_START":
      return {
        ...state,
        phase: "loading",
        requestId: action.requestId,
        activeQuery: action.query,
        lastQuery: action.query,
        notes: [],
        error: null,
        validationError: null,
        input: action.input ?? state.input,
      };
    case "LOAD_SUCCESS": {
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      const hasNotes = action.notes.length > 0;
      return {
        ...state,
        phase: hasNotes
          ? "list"
          : action.query
            ? "search-empty"
            : "empty",
        notes: hasNotes ? action.notes : [],
        activeQuery: action.query,
        lastQuery: action.query,
        error: null,
      };
    }
    case "LOAD_ERROR": {
      if (action.requestId !== state.requestId || state.phase !== "loading") {
        return state;
      }
      return {
        ...state,
        phase: "error",
        notes: [],
        error: action.error,
        activeQuery: action.query,
        lastQuery: action.query,
      };
    }
    case "UNAUTHORIZED": {
      if (action.requestId !== state.requestId) {
        return state;
      }
      return {
        ...state,
        phase: "unauthorized",
        notes: [],
        activeQuery: null,
        lastQuery: null,
        error: null,
        validationError: null,
        input: "",
      };
    }
    default:
      return state;
  }
}
