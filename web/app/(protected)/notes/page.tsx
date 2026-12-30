import { unstable_noStore } from "next/cache";
import { ProtectedShell } from "../../../components/auth/ProtectedShell.tsx";
import { NotesPageContent } from "../../../components/notes/NotesPageContent.tsx";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Halaman /notes adalah route terproteksi. Guard server-side tetap dilakukan
 * middleware dan protected layout; halaman ini merender shell (identitas
 * pengguna + logout) dan area daftar/pencarian catatan yang mengambil data
 * melalui API client terpusat untuk sesi aktif.
 */
export default function NotesPage() {
  unstable_noStore();
  return (
    <ProtectedShell>
      <NotesPageContent />
    </ProtectedShell>
  );
}
