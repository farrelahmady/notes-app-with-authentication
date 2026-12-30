import Link from "next/link";
import { ERROR_MESSAGES } from "../../lib/errors.ts";
import { StatePanel } from "./StatePanel.tsx";

export interface NoteNotFoundStateProps {
  backHref?: string;
  headingId?: string;
  className?: string;
}

const BACK_LINK_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

/**
 * State 404 generik yang sama untuk catatan tidak ada maupun catatan pengguna
 * lain. Sengaja tidak menerima data catatan dan tidak merender aksi mutasi,
 * timestamp, pemilik, atau detail error server.
 */
export function NoteNotFoundState({
  backHref = "/notes",
  headingId = "note-not-found-heading",
  className,
}: NoteNotFoundStateProps) {
  return (
    <div className={`w-full min-w-0${className ? ` ${className}` : ""}`}>
      <StatePanel
        title="Catatan tidak ditemukan"
        headingId={headingId}
        actions={
          <Link href={backHref} className={BACK_LINK_CLASS}>
            Kembali ke daftar catatan
          </Link>
        }
      >
        <p className="min-w-0 break-words text-sm text-slate-700 [overflow-wrap:anywhere]">
          {ERROR_MESSAGES.notFoundDescription}
        </p>
      </StatePanel>
    </div>
  );
}

export default NoteNotFoundState;
