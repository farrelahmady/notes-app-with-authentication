"use client";

import {
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  createNote,
  getNote,
  updateNote,
} from "../../lib/api/notes.ts";
import {
  createNoteEditorController,
  type NoteEditorController,
} from "../../lib/notes/note-editor-controller.ts";
import type { NoteEditorMode } from "../../lib/notes/note-editor-state.ts";
import {
  buildNoteCreateHref,
  buildNoteDetailHref,
  buildNoteEditHref,
  buildNotesListHref,
  completeNoteEditorNavigation,
} from "../../lib/notes/notes-revalidation.ts";
import { normalizeSearchQuery } from "../../lib/notes/search.ts";
import { useSession } from "../auth/SessionProvider.tsx";
import { NoteEditorView } from "./NoteEditorView.tsx";

export interface NoteEditorPageContentProps {
  mode: NoteEditorMode;
  noteId?: string | null;
}

/**
 * Kontainer klien halaman buat/ubah catatan. Guard server-side dan
 * SessionProvider sudah memastikan user valid; controller memakai API client
 * terautentikasi untuk create/update/GET catatan. Navigasi hanya dilakukan
 * setelah outcome sukses dari respons server, sementara Batal hanya berpindah
 * halaman tanpa request. Revalidasi daftar/pencarian dijalankan lewat helper
 * terpusat dengan q aktif.
 */
export function NoteEditorPageContent({
  mode,
  noteId = null,
}: NoteEditorPageContentProps) {
  const { user, getSignal } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = normalizeSearchQuery(searchParams?.get("q") ?? "");
  const queryRef = useRef(query);
  queryRef.current = query;
  const getSignalRef = useRef(getSignal);
  getSignalRef.current = getSignal;
  const controllerRef = useRef<{
    key: string;
    controller: NoteEditorController;
  } | null>(null);

  const controllerKey = `${mode}:${noteId ?? ""}`;
  if (
    controllerRef.current === null ||
    controllerRef.current.key !== controllerKey
  ) {
    const resolvedNoteId = mode === "edit" ? noteId : null;
    controllerRef.current = {
      key: controllerKey,
      controller: createNoteEditorController({
        mode,
        noteId: resolvedNoteId,
        fetchNote:
          mode === "edit"
            ? ({ id, signal }) => getNote(id, { signal })
            : undefined,
        createNote:
          mode === "create"
            ? ({ values, signal }) => createNote(values, { signal })
            : undefined,
        updateNote:
          mode === "edit"
            ? ({ id, values, signal }) => updateNote(id, values, { signal })
            : undefined,
        getExternalSignal: () => getSignalRef.current(),
        getNextPath: () => {
          const activeQuery = queryRef.current;
          return mode === "edit" && resolvedNoteId
            ? buildNoteEditHref(resolvedNoteId, activeQuery)
            : buildNoteCreateHref(activeQuery);
        },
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
  const detailHref =
    mode === "edit" && noteId ? buildNoteDetailHref(noteId, query) : undefined;

  useEffect(() => {
    if (!userId) {
      return;
    }
    void controller.activateUser(userId);
    return () => {
      controller.deactivateUser();
    };
  }, [controller, userId]);

  return (
    <div className="flex w-full min-w-0 flex-col">
      <NoteEditorView
        state={state}
        listHref={listHref}
        detailHref={detailHref}
        query={query}
        onSubmit={async (values) => {
          const outcome = await controller.submit(values);
          if (outcome.kind === "created" || outcome.kind === "updated") {
            completeNoteEditorNavigation({
              noteId: outcome.note.id,
              q: queryRef.current,
              router,
              navigate: (href) => router.replace(href),
            });
          }
        }}
        onCancel={() => {
          if (mode === "edit" && noteId) {
            router.push(buildNoteDetailHref(noteId, queryRef.current));
            return;
          }
          router.push(buildNotesListHref(queryRef.current));
        }}
        onRetryLoad={() => {
          void controller.retryLoad();
        }}
        onValuesChange={() => {
          controller.clearSubmitErrors();
        }}
      />
    </div>
  );
}

export default NoteEditorPageContent;
