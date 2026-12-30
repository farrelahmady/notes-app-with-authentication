import type { Note, NoteWriteRequest } from "../api/types.ts";
import { mapNoteError, type MappedNoteError } from "./note-errors.ts";
import {
  createInitialNoteEditorState,
  noteEditorReducer,
  type NoteEditorAction,
  type NoteEditorMode,
  type NoteEditorState,
} from "./note-editor-state.ts";
import {
  prepareNoteSubmission,
  type NoteFieldErrors,
  type NoteFormValues,
} from "./note-form-validation.ts";
import {
  buildNoteCreateHref,
  buildNoteEditHref,
} from "./notes-revalidation.ts";

export interface FetchEditorNoteParams {
  id: string;
  signal: AbortSignal;
}

export type FetchEditorNote = (params: FetchEditorNoteParams) => Promise<Note>;

export interface CreateEditorNoteParams {
  values: NoteWriteRequest;
  signal: AbortSignal;
}

export type CreateEditorNoteRequest = (
  params: CreateEditorNoteParams,
) => Promise<Note>;

export interface UpdateEditorNoteParams {
  id: string;
  values: NoteWriteRequest;
  signal: AbortSignal;
}

export type UpdateEditorNoteRequest = (
  params: UpdateEditorNoteParams,
) => Promise<Note>;

export interface NoteEditorControllerOptions {
  mode: NoteEditorMode;
  noteId?: string | null;
  fetchNote?: FetchEditorNote;
  createNote?: CreateEditorNoteRequest;
  updateNote?: UpdateEditorNoteRequest;
  getExternalSignal?: () => AbortSignal | undefined;
  getNextPath?: () => string;
}

export type NoteEditorSubmitOutcome =
  | { kind: "created"; note: Note }
  | { kind: "updated"; note: Note }
  | {
      kind: "validation";
      fieldErrors: NoteFieldErrors;
      formError: string;
    }
  | { kind: "not-found" }
  | { kind: "unauthorized"; loginUrl: string; error: MappedNoteError }
  | { kind: "error"; error: MappedNoteError }
  | { kind: "skipped" };

export interface NoteEditorController {
  getState: () => NoteEditorState;
  subscribe: (listener: () => void) => () => void;
  activateUser: (userId: string) => Promise<void>;
  deactivateUser: () => void;
  retryLoad: () => Promise<void>;
  submit: (values: NoteFormValues) => Promise<NoteEditorSubmitOutcome>;
  clearSubmitErrors: () => void;
}

/**
 * Controller headless halaman buat/ubah catatan. Mode create langsung siap
 * tanpa fetch; mode edit memuat catatan lebih dulu lewat GET terautentikasi.
 * Submit berjalan single-flight, mempertahankan input pada error 400/5xx/
 * jaringan (state form tidak di-reset), membersihkan data pada 401/404, dan
 * mengembalikan outcome sukses berisi Note dari respons server agar pemanggil
 * dapat merevalidasi daftar lalu bernavigasi ke detail.
 */
export function createNoteEditorController(
  options: NoteEditorControllerOptions,
): NoteEditorController {
  const noteId = options.mode === "edit" ? (options.noteId ?? null) : null;
  let state = createInitialNoteEditorState(options.mode, noteId);
  let activeUserId: string | null = null;
  let sessionEpoch = 0;
  let sequence = 0;
  let loadInFlight: AbortController | null = null;
  let submitInFlight: AbortController | null = null;
  let submitLocked = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const dispatch = (action: NoteEditorAction) => {
    const next = noteEditorReducer(state, action);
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

  const abortLoad = () => {
    abortController(loadInFlight);
    loadInFlight = null;
  };

  const abortSubmit = () => {
    abortController(submitInFlight);
    submitInFlight = null;
  };

  const nextPath = () => {
    if (options.getNextPath) {
      return options.getNextPath();
    }
    if (options.mode === "edit" && noteId) {
      return buildNoteEditHref(noteId);
    }
    return buildNoteCreateHref();
  };

  const mapError = (error: unknown): MappedNoteError =>
    mapNoteError(error, { next: nextPath() });

  const attachExternalSignal = (
    controller: AbortController,
  ): (() => void) => {
    const externalSignal = options.getExternalSignal?.();
    if (!externalSignal) {
      return () => {};
    }
    const onExternalAbort = () => controller.abort();
    if (externalSignal.aborted) {
      controller.abort();
      return () => {};
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    return () => {
      externalSignal.removeEventListener("abort", onExternalAbort);
    };
  };

  const performLoad = async (): Promise<void> => {
    if (options.mode !== "edit" || !noteId || !activeUserId) {
      return;
    }
    const requestingUserId = activeUserId;
    const requestingEpoch = sessionEpoch;
    const requestId = ++sequence;
    abortLoad();
    const controller = new AbortController();
    loadInFlight = controller;
    const detachExternal = attachExternalSignal(controller);

    dispatch({ type: "LOAD_START", requestId });

    try {
      if (!options.fetchNote) {
        throw new Error("fetchNote is not configured");
      }
      const note = await options.fetchNote({
        id: noteId,
        signal: controller.signal,
      });
      if (
        requestId !== sequence ||
        requestingUserId !== activeUserId ||
        requestingEpoch !== sessionEpoch ||
        controller.signal.aborted
      ) {
        return;
      }
      dispatch({ type: "LOAD_SUCCESS", requestId, note });
    } catch (error) {
      if (
        requestId !== sequence ||
        requestingUserId !== activeUserId ||
        requestingEpoch !== sessionEpoch
      ) {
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
      detachExternal();
      if (loadInFlight === controller) {
        loadInFlight = null;
      }
    }
  };

  const activateUser = async (userId: string): Promise<void> => {
    activeUserId = userId;
    sessionEpoch += 1;
    sequence += 1;
    abortLoad();
    abortSubmit();
    submitLocked = false;
    dispatch({ type: "RESET", mode: options.mode, noteId, userId });
    if (options.mode === "edit") {
      await performLoad();
    }
  };

  const deactivateUser = () => {
    activeUserId = null;
    sessionEpoch += 1;
    sequence += 1;
    abortLoad();
    abortSubmit();
    submitLocked = false;
    dispatch({ type: "RESET", mode: options.mode, noteId, userId: null });
  };

  const retryLoad = async (): Promise<void> => {
    if (
      options.mode !== "edit" ||
      !activeUserId ||
      state.phase !== "error"
    ) {
      return;
    }
    await performLoad();
  };

  const clearSubmitErrors = (): void => {
    dispatch({ type: "CLEAR_SUBMIT_ERRORS" });
  };

  const submit = async (
    values: NoteFormValues,
  ): Promise<NoteEditorSubmitOutcome> => {
    if (
      state.phase !== "ready" ||
      state.submitPhase === "submitting" ||
      submitLocked
    ) {
      return { kind: "skipped" };
    }

    const check = prepareNoteSubmission(values);
    if (!check.valid) {
      dispatch({
        type: "SUBMIT_VALIDATION",
        fieldErrors: check.fieldErrors,
        formError: check.formError,
      });
      return {
        kind: "validation",
        fieldErrors: check.fieldErrors,
        formError: check.formError,
      };
    }

    if (options.mode === "edit" && !noteId) {
      return { kind: "skipped" };
    }

    const requestingEpoch = sessionEpoch;
    submitLocked = true;
    abortSubmit();
    const controller = new AbortController();
    submitInFlight = controller;
    const detachExternal = attachExternalSignal(controller);

    dispatch({ type: "SUBMIT_START" });

    try {
      const note =
        options.mode === "create"
          ? await (options.createNote
              ? options.createNote({
                  values: check.payload,
                  signal: controller.signal,
                })
              : Promise.reject(new Error("createNote is not configured")))
          : await (options.updateNote
              ? options.updateNote({
                  id: noteId as string,
                  values: check.payload,
                  signal: controller.signal,
                })
              : Promise.reject(new Error("updateNote is not configured")));

      if (requestingEpoch !== sessionEpoch || controller.signal.aborted) {
        return { kind: "skipped" };
      }

      dispatch({ type: "SUBMIT_SUCCESS", note });
      return options.mode === "create"
        ? { kind: "created", note }
        : { kind: "updated", note };
    } catch (error) {
      if (requestingEpoch !== sessionEpoch) {
        return { kind: "skipped" };
      }
      const mapped = mapError(error);
      if (mapped.kind === "unauthorized") {
        activeUserId = null;
        dispatch({ type: "SUBMIT_UNAUTHORIZED", error: mapped });
        return {
          kind: "unauthorized",
          loginUrl: mapped.loginUrl,
          error: mapped,
        };
      }
      if (controller.signal.aborted) {
        return { kind: "skipped" };
      }
      if (mapped.kind === "validation") {
        dispatch({
          type: "SUBMIT_VALIDATION",
          fieldErrors: mapped.fieldErrors,
          formError: mapped.message,
        });
        return {
          kind: "validation",
          fieldErrors: mapped.fieldErrors,
          formError: mapped.message,
        };
      }
      if (mapped.kind === "not-found") {
        dispatch({ type: "SUBMIT_NOT_FOUND" });
        return { kind: "not-found" };
      }
      dispatch({
        type: "SUBMIT_ERROR",
        error: mapped,
        formError: mapped.message,
      });
      return { kind: "error", error: mapped };
    } finally {
      detachExternal();
      if (submitInFlight === controller) {
        submitInFlight = null;
      }
      submitLocked = false;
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
    retryLoad,
    submit,
    clearSubmitErrors,
  };
}
