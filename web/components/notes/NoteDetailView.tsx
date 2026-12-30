import Link from "next/link";
import type { RefObject } from "react";
import type { NoteDetailState } from "../../lib/notes/note-detail-state.ts";
import { NOTE_UI_MESSAGES } from "../../lib/notes/note-errors.ts";
import { buildNoteEditHref } from "../../lib/notes/notes-revalidation.ts";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog.tsx";
import { ErrorState } from "./ErrorState.tsx";
import { LoadingState } from "./LoadingState.tsx";
import { NoteNotFoundState } from "./NoteNotFoundState.tsx";

export interface NoteDetailViewProps {
  state: NoteDetailState;
  listHref?: string;
  query?: string | null;
  onRetry?: () => void;
  onOpenDelete?: () => void;
  onCancelDelete?: () => void;
  onConfirmDelete?: () => void | Promise<void>;
  deleteDialogOpen?: boolean;
  deleteButtonRef?: RefObject<HTMLButtonElement | null>;
}

const BACK_LINK_CLASS =
  "inline-flex min-h-[44px] min-w-0 items-center break-words rounded-sm py-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2";

const EDIT_LINK_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

const DELETE_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-800 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-800 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

function formatTimestamp(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return null;
  }
}

function NoteDetailContent({
  state,
  listHref,
  editHref,
  onOpenDelete,
  onCancelDelete,
  onConfirmDelete,
  deleteDialogOpen,
  deleteButtonRef,
}: {
  state: NoteDetailState & { phase: "detail" };
  listHref: string;
  editHref: string;
  onOpenDelete?: () => void;
  onCancelDelete?: () => void;
  onConfirmDelete?: () => void | Promise<void>;
  deleteDialogOpen: boolean;
  deleteButtonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const note = state.note;
  if (!note) {
    return null;
  }
  const createdLabel = formatTimestamp(note.created_at);
  const updatedLabel = formatTimestamp(note.updated_at);
  const hasContent = note.content.length > 0;
  const pending = state.deletePhase === "deleting";

  return (
    <article
      aria-labelledby="note-detail-heading"
      className="flex w-full min-w-0 flex-col gap-5"
    >
      <div className="flex w-full min-w-0 flex-col gap-2">
        <Link href={listHref} className={BACK_LINK_CLASS}>
          Kembali ke daftar
        </Link>
        <h1
          id="note-detail-heading"
          className="min-w-0 break-words text-2xl font-semibold tracking-tight text-slate-900 [overflow-wrap:anywhere] sm:text-3xl"
        >
          {note.title}
        </h1>
      </div>

      <section
        aria-label="Isi catatan"
        className="flex w-full min-w-0 flex-col gap-4 rounded-lg border border-slate-200 bg-white px-4 py-5 sm:px-6 sm:py-6"
      >
        {hasContent ? (
          <div className="min-w-0 whitespace-pre-wrap break-words text-base leading-relaxed text-slate-800 [overflow-wrap:anywhere]">
            {note.content}
          </div>
        ) : (
          <p className="min-w-0 break-words text-sm text-slate-500">
            Belum ada isi catatan.
          </p>
        )}

        {createdLabel || updatedLabel ? (
          <dl className="flex w-full min-w-0 flex-col gap-1 border-t border-slate-200 pt-4 text-sm text-slate-600 sm:flex-row sm:flex-wrap sm:gap-x-6">
            {createdLabel ? (
              <div className="flex min-w-0 flex-wrap gap-1">
                <dt className="font-medium text-slate-700">Dibuat</dt>
                <dd className="min-w-0 break-words">
                  <time dateTime={note.created_at}>{createdLabel}</time>
                </dd>
              </div>
            ) : null}
            {updatedLabel ? (
              <div className="flex min-w-0 flex-wrap gap-1">
                <dt className="font-medium text-slate-700">Diperbarui</dt>
                <dd className="min-w-0 break-words">
                  <time dateTime={note.updated_at}>{updatedLabel}</time>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </section>

      <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Link href={editHref} className={EDIT_LINK_CLASS}>
          Ubah
        </Link>
        <button
          ref={deleteButtonRef}
          type="button"
          onClick={onOpenDelete}
          disabled={pending}
          aria-busy={pending ? "true" : undefined}
          className={DELETE_BUTTON_CLASS}
        >
          Hapus
        </button>
      </div>

      {deleteDialogOpen && onCancelDelete && onConfirmDelete ? (
        <ConfirmDeleteDialog
          noteTitle={note.title}
          pending={pending}
          error={state.deleteError?.message ?? null}
          onCancel={onCancelDelete}
          onConfirm={onConfirmDelete}
          returnFocusRef={deleteButtonRef}
        />
      ) : null}
    </article>
  );
}

/**
 * Tampilan presentational halaman detail catatan. Semua state eksklusif:
 * loading, detail, not-found generik, error dengan Coba lagi, unauthorized
 * kosong, dan deleted tanpa data catatan. 404 tidak pernah menerima data atau
 * aksi Ubah/Hapus.
 */
export function NoteDetailView({
  state,
  listHref = "/notes",
  query,
  onRetry,
  onOpenDelete,
  onCancelDelete,
  onConfirmDelete,
  deleteDialogOpen = false,
  deleteButtonRef,
}: NoteDetailViewProps) {
  if (state.phase === "guard-check" || state.phase === "loading") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-4">
        <LoadingState label="Memuat catatan..." variant="detail" />
      </div>
    );
  }

  if (state.phase === "not-found") {
    return <NoteNotFoundState backHref={listHref} />;
  }

  if (state.phase === "error") {
    return (
      <ErrorState
        title="Gagal memuat catatan"
        message={state.error?.message ?? NOTE_UI_MESSAGES.loadFailed}
        onRetry={onRetry ?? (() => {})}
        backHref={listHref}
        backLabel="Kembali ke daftar"
      />
    );
  }

  if (state.phase === "unauthorized") {
    return null;
  }

  if (state.phase === "deleted") {
    return (
      <p
        role="status"
        aria-live="polite"
        className="min-w-0 break-words rounded-lg border border-slate-200 bg-white px-4 py-5 text-sm text-slate-700 sm:px-6"
      >
        Catatan telah dihapus. Mengalihkan ke daftar…
      </p>
    );
  }

  if (state.phase === "detail") {
    const editHref = buildNoteEditHref(state.note?.id ?? state.noteId, query);
    return (
      <NoteDetailContent
        state={state as NoteDetailState & { phase: "detail" }}
        listHref={listHref}
        editHref={editHref}
        onOpenDelete={onOpenDelete}
        onCancelDelete={onCancelDelete}
        onConfirmDelete={onConfirmDelete}
        deleteDialogOpen={deleteDialogOpen}
        deleteButtonRef={deleteButtonRef}
      />
    );
  }

  return null;
}

export default NoteDetailView;
