"use client";

import {
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useSearchParams } from "next/navigation";
import { listNotes } from "../../lib/api/notes.ts";
import {
  createNotesController,
  type NotesController,
} from "../../lib/notes/notes-controller.ts";
import { subscribeNotesListInvalidated } from "../../lib/notes/notes-revalidation.ts";
import { normalizeSearchQuery } from "../../lib/notes/search.ts";
import { useSession } from "../auth/SessionProvider.tsx";
import { NotesPageHeader } from "./NotesPageHeader.tsx";
import { NotesResultsRegion } from "./NotesResultsRegion.tsx";
import { NotesSearchForm } from "./NotesSearchForm.tsx";

/**
 * Halaman /notes sisi klien. Guard server-side dan SessionProvider sudah
 * memastikan user valid sebelum komponen ini dirender; controller tetap
 * memulai dari state guard-check lalu memuat data untuk user aktif.
 */
export function NotesPageContent() {
  const { user, getSignal } = useSession();
  const searchParams = useSearchParams();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const getSignalRef = useRef(getSignal);
  getSignalRef.current = getSignal;
  const controllerRef = useRef<NotesController | null>(null);

  if (controllerRef.current === null) {
    controllerRef.current = createNotesController({
      fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
      getExternalSignal: () => getSignalRef.current(),
    });
  }
  const controller = controllerRef.current;
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const userId = user?.id ?? null;
  const urlQuery = normalizeSearchQuery(searchParams?.get("q") ?? "");

  useEffect(() => {
    if (!userId) {
      return;
    }
    void controller.activateUser(userId, urlQuery);
    return () => {
      controller.deactivateUser();
    };
  }, [controller, userId, urlQuery]);

  useEffect(() => {
    return subscribeNotesListInvalidated(() => {
      void controller.refresh();
    });
  }, [controller]);

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <NotesPageHeader />
      <NotesSearchForm
        value={state.input}
        onChange={(value) => controller.setInput(value)}
        onSubmit={() => {
          void controller.submitSearch(state.input);
        }}
        onClear={() => {
          void controller.clearSearch();
          inputRef.current?.focus();
        }}
        validationError={
          state.validationError ?? state.error?.fieldErrors?.q ?? null
        }
        submitting={state.phase === "loading"}
        disabled={
          state.phase === "guard-check" || state.phase === "unauthorized"
        }
        inputRef={inputRef}
      />
      <NotesResultsRegion
        state={state}
        onRetry={() => {
          void controller.retry();
        }}
        onClearSearch={() => {
          void controller.clearSearch();
          inputRef.current?.focus();
        }}
        onRefocusSearch={() => {
          inputRef.current?.focus();
        }}
      />
    </div>
  );
}

export default NotesPageContent;
