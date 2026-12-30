import Link from "next/link";
import type { Note } from "../../lib/api/types.ts";
import { buildNoteDetailHref } from "../../lib/notes/notes-revalidation.ts";

export interface NoteCardProps {
  note: Note;
  query?: string | null;
}

const TITLE_LINK_CLASS =
  "inline-flex min-h-[44px] min-w-11 max-w-full items-center break-words rounded-sm py-1 [overflow-wrap:anywhere] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2";

const DETAIL_LINK_CLASS =
  "inline-flex min-h-[44px] min-w-11 w-full items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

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

/**
 * Kartu catatan untuk satu item respons API. Judul selalu menjadi anchor nyata
 * ke /notes/<id> dan tautan detail terpisah memakai nama aksesibel unik yang
 * menyertakan judul. Semua kontrol terlihat tanpa bergantung pada hover dan
 * memiliki target sentuh minimal 44px dengan focus ring keyboard.
 */
export function NoteCard({ note, query }: NoteCardProps) {
  const updatedLabel = formatUpdatedAt(note.updated_at);
  const hasContent = note.content.trim().length > 0;
  const detailHref = buildNoteDetailHref(note.id, query);
  return (
    <li className="min-w-0">
      <article className="flex h-full min-w-0 flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="min-w-0 break-words text-lg font-semibold tracking-tight text-slate-900 [overflow-wrap:anywhere]">
          <Link href={detailHref} className={TITLE_LINK_CLASS}>
            {note.title}
          </Link>
        </h2>
        {hasContent ? (
          <p className="line-clamp-3 min-w-0 break-words text-sm text-slate-700 [overflow-wrap:anywhere]">
            {note.content}
          </p>
        ) : (
          <p className="min-w-0 break-words text-sm text-slate-500 [overflow-wrap:anywhere]">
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
            href={detailHref}
            aria-label={`Lihat detail: ${note.title}`}
            className={DETAIL_LINK_CLASS}
          >
            Lihat detail
          </Link>
        </div>
      </article>
    </li>
  );
}

export default NoteCard;
