"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { deleteNote, getNote } from "../../lib/api/notes.ts";
import {
  createNoteDetailController,
  type NoteDetailController,
} from "../../lib/notes/note-detail-controller.ts";
import {
  buildNoteDetailHref,
  buildNotesListHref,
  completeNoteDeleteNavigation,
} from "../../lib/notes/notes-revalidation.ts";
import { normalizeSearchQuery } from "../../lib/notes/search.ts";
import { useSession } from "../auth/SessionProvider.tsx";
import { NoteDetailView } from "./NoteDetailView.tsx";

export interface NoteDetailPageContentProps {
  noteId: string;
}

/**
 * Kontainer klien halaman /notes/[id]. Guard server-side dan SessionProvider
 * sudah memastikan user valid; controller memuat detail lewat API client
 * terautentikasi, menangani 404/401/5xx/jaringan, dan menjalankan delete
 * single-flight. Setelah delete sukses, daftar direvalidasi dan pengguna
 * diarahkan ke /notes dengan parameter q dipertahankan.
 */
export function NoteDetailPageContent({
  noteId,
}: NoteDetailPageContentProps) {
  const { user, getSignal } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const query = normalizeSearchQuery(searchParams?.get("q") ?? "");
  const queryRef = useRef(query);
  queryRef.current = query;
  const getSignalRef = useRef(getSignal);
  getSignalRef.current = getSignal;
  const controllerRef = useRef<{
    noteId: string;
    controller: NoteDetailController;
  } | null>(null);

  if (
    controllerRef.current === null ||
    controllerRef.current.noteId !== noteId
  ) {
    controllerRef.current = {
      noteId,
      controller: createNoteDetailController({
        noteId,
        fetchNote: ({ id, signal }) => getNote(id, { signal }),
        deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
        getExternalSignal: () => getSignalRef.current(),
        getNextPath: () => buildNoteDetailHref(noteId, queryRef.current),
      }),
    };
  }
  const controller = controllerRef.current.controller;
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const userId = user?.id ?? null;
  const listHref = buildNotesListHref(query);

  useEffect(() => {
    if (!userId) {
      return;
    }
    setDeleteDialogOpen(false);
    void controller.activateUser(userId);
    return () => {
      controller.deactivateUser();
    };
  }, [controller, userId]);

  return (
    <div className="flex w-full min-w-0 flex-col">
      <NoteDetailView
        state={state}
        listHref={listHref}
        query={query}
        onRetry={() => {
          void controller.retry();
        }}
        onOpenDelete={() => {
          controller.clearDeleteError();
          setDeleteDialogOpen(true);
        }}
        onCancelDelete={() => {
          if (state.deletePhase === "deleting") {
            return;
          }
          controller.clearDeleteError();
          setDeleteDialogOpen(false);
        }}
        onConfirmDelete={async () => {
          const result = await controller.deleteCurrent();
          if (result.kind === "deleted") {
            setDeleteDialogOpen(false);
            completeNoteDeleteNavigation({
              q: queryRef.current,
              router,
              replace: (href) => router.replace(href),
            });
            return;
          }
          if (result.kind === "not-found" || result.kind === "unauthorized") {
            setDeleteDialogOpen(false);
          }
        }}
        deleteDialogOpen={deleteDialogOpen}
        deleteButtonRef={deleteButtonRef}
      />
    </div>
  );
}

export default NoteDetailPageContent;
