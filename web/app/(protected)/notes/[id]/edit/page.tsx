import { unstable_noStore } from "next/cache";
import { ProtectedShell } from "../../../../../components/auth/ProtectedShell.tsx";
import { NoteEditPageContent } from "../../../../../components/notes/NoteEditPageContent.tsx";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type NoteEditPageProps = {
  params: Promise<{ id: string }>;
};

/**
 * Halaman ubah catatan /notes/[id]/edit adalah route terproteksi. Server
 * Component hanya merender shell dan kontainer klien; data catatan dimuat
 * lewat API client terautentikasi setelah guard sesi lolos.
 */
export default async function NoteEditPage({ params }: NoteEditPageProps) {
  unstable_noStore();
  const resolved = await params;
  const noteId = typeof resolved?.id === "string" ? resolved.id : "";
  return (
    <ProtectedShell>
      <NoteEditPageContent noteId={noteId} />
    </ProtectedShell>
  );
}
