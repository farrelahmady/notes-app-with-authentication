"use client";

import { NoteEditorPageContent } from "./NoteEditorPageContent.tsx";

/**
 * Kontainer halaman /notes/new. Tidak memuat data awal; form langsung siap
 * setelah guard sesi lolos dan submit memakai POST /notes.
 */
export function NoteCreatePageContent() {
  return <NoteEditorPageContent mode="create" />;
}

export default NoteCreatePageContent;
