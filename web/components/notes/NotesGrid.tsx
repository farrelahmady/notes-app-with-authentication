import type { Note } from "../../lib/api/types.ts";
import { NoteCard } from "./NoteCard.tsx";

export interface NotesGridProps {
  notes: Note[];
  query?: string | null;
}

export const NOTES_GRID_CLASS =
  "grid w-full min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3";

/**
 * Daftar semantik catatan. Satu kolom pada viewport sempit (<768px), dua kolom
 * pada tablet (>=768px), dan tiga kolom pada desktop (>=1280px). Setiap item
 * memakai min-w-0 agar konten panjang tidak mendorong overflow horizontal.
 */
export function NotesGrid({ notes, query }: NotesGridProps) {
  return (
    <ul className={NOTES_GRID_CLASS}>
      {notes.map((note) => (
        <NoteCard key={note.id} note={note} query={query} />
      ))}
    </ul>
  );
}

export default NotesGrid;
