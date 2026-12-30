import { unstable_noStore } from "next/cache";
import { ProtectedShell } from "../../../components/auth/ProtectedShell.tsx";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Halaman /notes adalah shell area terproteksi. Guard server-side tetap
 * dilakukan middleware dan protected layout; halaman ini hanya merender
 * ProtectedShell (identitas pengguna, logout, placeholder catatan) dan tidak
 * merender apa pun bila sesi tidak valid.
 */
export default function NotesPage() {
  unstable_noStore();
  return <ProtectedShell />;
}
