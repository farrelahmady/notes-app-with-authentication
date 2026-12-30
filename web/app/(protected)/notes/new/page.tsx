import { unstable_noStore } from "next/cache";
import { ProtectedShell } from "../../../../components/auth/ProtectedShell.tsx";
import { NoteCreatePageContent } from "../../../../components/notes/NoteCreatePageContent.tsx";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Halaman buat catatan /notes/new adalah route terproteksi di bawah middleware
 * /notes/:path* dan ProtectedLayout. Tidak ada data catatan yang diambil saat
 * SSR; form klien memakai API client terautentikasi untuk POST /notes.
 */
export default function NoteCreatePage() {
  unstable_noStore();
  return (
    <ProtectedShell>
      <NoteCreatePageContent />
    </ProtectedShell>
  );
}
