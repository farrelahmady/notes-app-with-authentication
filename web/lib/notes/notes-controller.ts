import type { Note } from "../api/types.ts";
import { mapNotesError } from "./notes-errors.ts";
import {
  createInitialNotesState,
  notesReducer,
  type NotesAction,
  type NotesState,
} from "./notes-state.ts";
import {
  normalizeSearchQuery,
  validateSearchQuery,
} from "./search.ts";

export interface FetchNotesParams {
  q: string | undefined;
  signal: AbortSignal;
}

export type FetchNotes = (params: FetchNotesParams) => Promise<Note[]>;

export interface NotesControllerOptions {
  fetchNotes: FetchNotes;
  getExternalSignal?: () => AbortSignal | undefined;
}

export interface NotesController {
  getState: () => NotesState;
  subscribe: (listener: () => void) => () => void;
  activateUser: (userId: string, initialQuery?: string | null) => Promise<void>;
  deactivateUser: () => void;
  setInput: (value: string) => void;
  submitSearch: (rawInput: string) => Promise<void>;
  clearSearch: () => Promise<void>;
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * Controller headless halaman /notes. Seluruh transisi state, single-flight
 * submit, retry parameter terakhir, 401 cleanup, dan pengabaian respons stale
 * terjadi di sini sehingga dapat diuji tanpa browser dan dipakai langsung oleh
 * komponen React melalui useSyncExternalStore.
 */
export function createNotesController(
  options: NotesControllerOptions,
): NotesController {
  let state = createInitialNotesState();
  let activeUserId: string | null = null;
  let sequence = 0;
  let inFlight: AbortController | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const dispatch = (action: NotesAction) => {
    const next = notesReducer(state, action);
    if (next !== state) {
      state = next;
      emit();
    }
  };

  const abortInFlight = () => {
    if (inFlight) {
      inFlight.abort();
      inFlight = null;
    }
  };

  const performLoad = async (
    query: string | null,
    input?: string,
  ): Promise<void> => {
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

    dispatch({
      type: "LOAD_START",
      requestId,
      query,
      input,
    });

    try {
      const notes = await options.fetchNotes({
        q: query ?? undefined,
        signal: controller.signal,
      });
      if (
        requestId !== sequence ||
        requestingUserId !== activeUserId ||
        controller.signal.aborted
      ) {
        return;
      }
      dispatch({
        type: "LOAD_SUCCESS",
        requestId,
        query,
        notes,
      });
    } catch (error) {
      if (
        requestId !== sequence ||
        requestingUserId !== activeUserId
      ) {
        return;
      }
      const mapped = mapNotesError(error);
      if (mapped.kind === "ignored") {
        return;
      }
      if (mapped.kind === "unauthorized") {
        activeUserId = null;
        dispatch({ type: "UNAUTHORIZED", requestId });
        return;
      }
      if (controller.signal.aborted) {
        return;
      }
      dispatch({
        type: "LOAD_ERROR",
        requestId,
        query,
        error: mapped.error,
      });
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (inFlight === controller) {
        inFlight = null;
      }
    }
  };

  const activateUser = async (
    userId: string,
    initialQuery?: string | null,
  ): Promise<void> => {
    activeUserId = userId;
    sequence += 1;
    abortInFlight();
    dispatch({ type: "RESET", userId });
    const normalizedQuery = normalizeSearchQuery(initialQuery);
    const query =
      normalizedQuery.length > 0 && validateSearchQuery(normalizedQuery) === null
        ? normalizedQuery
        : null;
    if (query) {
      dispatch({ type: "SET_INPUT", value: query });
    }
    await performLoad(query, query ?? undefined);
  };

  const deactivateUser = () => {
    activeUserId = null;
    sequence += 1;
    abortInFlight();
    dispatch({ type: "RESET", userId: null });
  };

  const setInput = (value: string) => {
    dispatch({ type: "SET_INPUT", value });
  };

  const submitSearch = async (rawInput: string): Promise<void> => {
    if (!activeUserId) {
      return;
    }
    if (
      state.phase === "loading" ||
      state.phase === "guard-check" ||
      state.phase === "unauthorized"
    ) {
      return;
    }
    const validationError = validateSearchQuery(rawInput);
    if (validationError) {
      dispatch({ type: "SET_INPUT", value: rawInput });
      return;
    }
    const normalized = normalizeSearchQuery(rawInput);
    const query = normalized.length > 0 ? normalized : null;
    await performLoad(query, rawInput);
  };

  const clearSearch = async (): Promise<void> => {
    if (!activeUserId) {
      return;
    }
    await performLoad(null, "");
  };

  const retry = async (): Promise<void> => {
    if (!activeUserId || state.phase !== "error") {
      return;
    }
    await performLoad(state.lastQuery);
  };

  const refresh = async (): Promise<void> => {
    if (
      !activeUserId ||
      state.phase === "guard-check" ||
      state.phase === "unauthorized"
    ) {
      return;
    }
    await performLoad(state.activeQuery, state.input);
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
    setInput,
    submitSearch,
    clearSearch,
    retry,
    refresh,
  };
}
