import Link from "next/link";
import type { Note } from "../../lib/api/types.ts";
import type { NotesState } from "../../lib/notes/notes-state.ts";
import { NOTES_MESSAGES } from "../../lib/notes/search.ts";
import { StatePanel } from "./StatePanel.tsx";

export interface NotesResultsRegionProps {
  state: NotesState;
  onRetry?: () => void;
  onClearSearch?: () => void;
  onRefocusSearch?: () => void;
}

const SKELETON_ITEMS = [0, 1, 2];
const CARD_GRID_CLASS =
  "grid w-full min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3";

const ACTION_LINK_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

const ACTION_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

function formatUpdatedAt(value: string): string | null {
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

function NoteCard({ note }: { note: Note }) {
  const updatedLabel = formatUpdatedAt(note.updated_at);
  const hasContent = note.content.trim().length > 0;
  return (
    <li className="min-w-0">
      <article className="flex h-full min-w-0 flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="min-w-0 break-words text-lg font-semibold tracking-tight text-slate-900">
          <Link
            href={`/notes/${note.id}`}
            className="break-words rounded-sm [overflow-wrap:anywhere] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
          >
            {note.title}
          </Link>
        </h2>
        {hasContent ? (
          <p className="line-clamp-3 min-w-0 break-words text-sm text-slate-700 [overflow-wrap:anywhere]">
            {note.content}
          </p>
        ) : (
          <p className="min-w-0 break-words text-sm text-slate-500">
            Belum ada isi catatan.
          </p>
        )}
        {updatedLabel ? (
          <p className="min-w-0 break-words text-xs text-slate-600">
            Diperbarui{" "}
            <time dateTime={note.updated_at}>{updatedLabel}</time>
          </p>
        ) : null}
        <div className="mt-auto flex w-full min-w-0">
          <Link
            href={`/notes/${note.id}`}
            aria-label={`Lihat detail: ${note.title}`}
            className={ACTION_BUTTON_CLASS}
          >
            Lihat detail
          </Link>
        </div>
      </article>
    </li>
  );
}

/**
 * Region hasil landmark tunggal. Hanya satu state yang dirender: guard-check,
 * loading, daftar, kosong, hasil pencarian kosong, atau error non-401.
 */
export function NotesResultsRegion({
  state,
  onRetry,
  onClearSearch,
  onRefocusSearch,
}: NotesResultsRegionProps) {
  const busy = state.phase === "guard-check" || state.phase === "loading";

  if (state.phase === "unauthorized") {
    return null;
  }

  return (
    <section
      aria-label="Hasil catatan"
      aria-busy={busy ? "true" : undefined}
      aria-live="polite"
      className="flex w-full min-w-0 flex-col gap-4"
    >
      {state.phase === "guard-check" ? (
        <p
          role="status"
          className="min-w-0 break-words rounded-lg border border-slate-200 bg-white px-4 py-5 text-sm text-slate-700 sm:px-6"
        >
          {NOTES_MESSAGES.guardChecking}
        </p>
      ) : null}

      {state.phase === "loading" ? (
        <div className="flex w-full min-w-0 flex-col gap-3">
          <p role="status" className="min-w-0 text-sm text-slate-700">
            {state.activeQuery
              ? NOTES_MESSAGES.loadingSearch
              : NOTES_MESSAGES.loadingNotes}
          </p>
          <div aria-hidden="true" className={CARD_GRID_CLASS}>
            {SKELETON_ITEMS.map((item) => (
              <div
                key={item}
                className="min-w-0 rounded-lg border border-slate-200 bg-slate-100"
              >
                <div className="flex flex-col gap-3 p-4 sm:p-5">
                  <div className="h-5 w-3/4 rounded bg-slate-200" />
                  <div className="h-3 w-full rounded bg-slate-200" />
                  <div className="h-3 w-5/6 rounded bg-slate-200" />
                  <div className="h-3 w-2/3 rounded bg-slate-200" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {state.phase === "list" ? (
        <>
          <p role="status" className="sr-only">
            Menampilkan {state.notes.length} catatan.
          </p>
          <ul className={CARD_GRID_CLASS}>
            {state.notes.map((note) => (
              <NoteCard key={note.id} note={note} />
            ))}
          </ul>
        </>
      ) : null}

      {state.phase === "empty" ? (
        <StatePanel
          title={NOTES_MESSAGES.emptyTitle}
          headingId="notes-empty-heading"
          actions={
            <Link href="/notes/new" className={ACTION_LINK_CLASS}>
              {NOTES_MESSAGES.emptyAction}
            </Link>
          }
        >
          <p className="min-w-0 break-words text-sm text-slate-700">
            {NOTES_MESSAGES.emptyDescription}
          </p>
        </StatePanel>
      ) : null}

      {state.phase === "search-empty" ? (
        <StatePanel
          title={NOTES_MESSAGES.searchEmptyTitle}
          headingId="notes-search-empty-heading"
          actions={
            <button
              type="button"
              onClick={onClearSearch}
              className={ACTION_BUTTON_CLASS}
            >
              {NOTES_MESSAGES.clearSearch}
            </button>
          }
        >
          <p className="min-w-0 break-words text-sm text-slate-700">
            Tidak ada catatan yang cocok dengan kata kunci{" "}
            <span className="font-medium text-slate-900">
              &ldquo;{state.activeQuery ?? ""}&rdquo;
            </span>
            .
          </p>
        </StatePanel>
      ) : null}

      {state.phase === "error" ? (
        <StatePanel
          tone="alert"
          title={NOTES_MESSAGES.errorTitle}
          headingId="notes-error-heading"
          actions={
            <>
              <button
                type="button"
                onClick={onRetry}
                className={ACTION_LINK_CLASS}
              >
                {NOTES_MESSAGES.retry}
              </button>
              {state.error?.refocusSearch ? (
                <button
                  type="button"
                  onClick={onRefocusSearch}
                  className={ACTION_BUTTON_CLASS}
                >
                  {NOTES_MESSAGES.editSearch}
                </button>
              ) : null}
            </>
          }
        >
          <p className="min-w-0 break-words text-sm text-red-800">
            {state.error?.message ?? NOTES_MESSAGES.loadFailed}
          </p>
        </StatePanel>
      ) : null}
    </section>
  );
}

export default NotesResultsRegion;
