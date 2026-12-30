import { unstable_noStore } from "next/cache";
import { ProtectedShell } from "../../../../components/auth/ProtectedShell.tsx";
import { NoteDetailPageContent } from "../../../../components/notes/NoteDetailPageContent.tsx";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type NoteDetailPageProps = {
  params: Promise<{ id: string }>;
};

/**
 * Halaman detail /notes/[id] adalah route terproteksi. Guard server-side
 * dilakukan middleware /notes/:path* dan protected layout; halaman hanya
 * merender shell dan kontainer klien yang mengambil detail dari server lewat
 * API client terautentikasi. Tidak ada data catatan yang dirender saat SSR.
 */
export default async function NoteDetailPage({
  params,
}: NoteDetailPageProps) {
  unstable_noStore();
  const resolved = await params;
  const noteId = typeof resolved?.id === "string" ? resolved.id : "";
  return (
    <ProtectedShell>
      <NoteDetailPageContent noteId={noteId} />
    </ProtectedShell>
  );
}
