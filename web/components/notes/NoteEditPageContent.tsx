"use client";

import { NoteEditorPageContent } from "./NoteEditorPageContent.tsx";

export interface NoteEditPageContentProps {
  noteId: string;
}

/**
 * Kontainer halaman /notes/[id]/edit. Memuat catatan dari server sebelum
 * menampilkan form dan submit memakai PUT /notes/{id}.
 */
export function NoteEditPageContent({ noteId }: NoteEditPageContentProps) {
  return <NoteEditorPageContent mode="edit" noteId={noteId} />;
}

export default NoteEditPageContent;
