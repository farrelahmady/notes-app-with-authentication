import type { Note } from "../api/types.ts";
import { mapNoteError, type MappedNoteError } from "./note-errors.ts";
import {
  createInitialNoteDetailState,
  noteDetailReducer,
  type NoteDetailAction,
  type NoteDetailState,
} from "./note-detail-state.ts";
import { buildNoteDetailHref } from "./notes-revalidation.ts";

export interface FetchNoteParams {
  id: string;
  signal: AbortSignal;
}

export type FetchNote = (params: FetchNoteParams) => Promise<Note>;

export interface DeleteNoteParams {
  id: string;
  signal: AbortSignal;
}

export type DeleteNoteRequest = (params: DeleteNoteParams) => Promise<unknown>;

export interface NoteDetailControllerOptions {
  noteId: string;
  fetchNote: FetchNote;
  deleteNote: DeleteNoteRequest;
  getExternalSignal?: () => AbortSignal | undefined;
  getNextPath?: () => string;
}

export type NoteDeleteOutcome =
  | { kind: "deleted"; id: string }
  | { kind: "not-found" }
  | { kind: "unauthorized"; loginUrl: string }
  | { kind: "error"; error: MappedNoteError }
  | { kind: "skipped" };

export interface NoteDetailController {
  getState: () => NoteDetailState;
  subscribe: (listener: () => void) => () => void;
  activateUser: (userId: string) => Promise<void>;
  deactivateUser: () => void;
  retry: () => Promise<void>;
  deleteCurrent: () => Promise<NoteDeleteOutcome>;
  clearDeleteError: () => void;
}

/**
 * Controller headless halaman detail /notes/[id]. Mengorkestrasi loading,
 * 404 generik, error 5xx/jaringan, 401, retry, dan delete single-flight tanpa
 * menyentuh storage. Navigasi setelah delete sukses diserahkan ke pemanggil
 * melalui outcome agar helper revalidasi/q tetap menjadi satu sumber.
 */
export function createNoteDetailController(
  options: NoteDetailControllerOptions,
): NoteDetailController {
  let state = createInitialNoteDetailState(options.noteId);
  let activeUserId: string | null = null;
  let sequence = 0;
  let inFlight: AbortController | null = null;
  let deleteInFlight: AbortController | null = null;
  let deleteLocked = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const dispatch = (action: NoteDetailAction) => {
    const next = noteDetailReducer(state, action);
    if (next !== state) {
      state = next;
      emit();
    }
  };

  const abortController = (controller: AbortController | null) => {
    if (controller) {
      controller.abort();
    }
  };

  const abortInFlight = () => {
    abortController(inFlight);
    inFlight = null;
  };

  const abortDeleteInFlight = () => {
    abortController(deleteInFlight);
    deleteInFlight = null;
  };

  const nextPath = () =>
    options.getNextPath?.() ?? buildNoteDetailHref(options.noteId);
  const mapError = (error: unknown): MappedNoteError =>
    mapNoteError(error, { next: nextPath() });

  const performLoad = async (): Promise<void> => {
    if (!activeUserId) {
      return;
    }
    const requestingUserId = activeUserId;
    const requestId = ++sequence;
    abortInFlight();
    const controller = new AbortController();
    inFlight = controller;

    const externalSignal = options.getExternalSignal?.();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    dispatch({ type: "LOAD_START", requestId });

    try {
      const note = await options.fetchNote({
        id: options.noteId,
        signal: controller.signal,
      });
      if (
        requestId !== sequence ||
        requestingUserId !== activeUserId ||
        controller.signal.aborted
      ) {
        return;
      }
      dispatch({ type: "LOAD_SUCCESS", requestId, note });
    } catch (error) {
      if (requestId !== sequence || requestingUserId !== activeUserId) {
        return;
      }
      const mapped = mapError(error);
      if (mapped.kind === "not-found") {
        dispatch({ type: "LOAD_NOT_FOUND", requestId });
        return;
      }
      if (mapped.kind === "unauthorized") {
        activeUserId = null;
        dispatch({
          type: "LOAD_UNAUTHORIZED",
          requestId,
          error: mapped,
        });
        return;
      }
      if (controller.signal.aborted) {
        return;
      }
      dispatch({ type: "LOAD_ERROR", requestId, error: mapped });
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (inFlight === controller) {
        inFlight = null;
      }
    }
  };

  const activateUser = async (userId: string): Promise<void> => {
    activeUserId = userId;
    sequence += 1;
    abortInFlight();
    abortDeleteInFlight();
    deleteLocked = false;
    dispatch({ type: "RESET", userId, noteId: options.noteId });
    await performLoad();
  };

  const deactivateUser = () => {
    activeUserId = null;
    sequence += 1;
    abortInFlight();
    abortDeleteInFlight();
    deleteLocked = false;
    dispatch({ type: "RESET", userId: null, noteId: options.noteId });
  };

  const retry = async (): Promise<void> => {
    if (!activeUserId || state.phase !== "error") {
      return;
    }
    await performLoad();
  };

  const clearDeleteError = (): void => {
    dispatch({ type: "DELETE_CLEAR_ERROR" });
  };

  const deleteCurrent = async (): Promise<NoteDeleteOutcome> => {
    if (
      !activeUserId ||
      state.phase !== "detail" ||
      !state.note ||
      state.deletePhase === "deleting" ||
      deleteLocked
    ) {
      return { kind: "skipped" };
    }
    const requestingUserId = activeUserId;
    deleteLocked = true;
    abortDeleteInFlight();
    const controller = new AbortController();
    deleteInFlight = controller;

    const externalSignal = options.getExternalSignal?.();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    dispatch({ type: "DELETE_START" });

    try {
      await options.deleteNote({
        id: options.noteId,
        signal: controller.signal,
      });
      if (
        requestingUserId !== activeUserId ||
        controller.signal.aborted ||
        state.phase !== "detail"
      ) {
        return { kind: "skipped" };
      }
      dispatch({ type: "DELETE_SUCCESS" });
      return { kind: "deleted", id: options.noteId };
    } catch (error) {
      if (requestingUserId !== activeUserId || state.phase !== "detail") {
        return { kind: "skipped" };
      }
      const mapped = mapError(error);
      if (mapped.kind === "not-found") {
        dispatch({ type: "DELETE_NOT_FOUND" });
        return { kind: "not-found" };
      }
      if (mapped.kind === "unauthorized") {
        activeUserId = null;
        dispatch({ type: "DELETE_UNAUTHORIZED", error: mapped });
        return { kind: "unauthorized", loginUrl: mapped.loginUrl };
      }
      if (controller.signal.aborted) {
        return { kind: "skipped" };
      }
      dispatch({ type: "DELETE_ERROR", error: mapped });
      return { kind: "error", error: mapped };
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (deleteInFlight === controller) {
        deleteInFlight = null;
      }
      deleteLocked = false;
    }
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activateUser,
    deactivateUser,
    retry,
    deleteCurrent,
    clearDeleteError,
  };
}
