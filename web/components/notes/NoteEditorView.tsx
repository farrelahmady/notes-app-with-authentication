import Link from "next/link";
import type { NoteEditorState } from "../../lib/notes/note-editor-state.ts";
import type { NoteFormValues } from "../../lib/notes/note-form-validation.ts";
import { NOTE_UI_MESSAGES } from "../../lib/notes/note-errors.ts";
import { ErrorState } from "./ErrorState.tsx";
import { LoadingState } from "./LoadingState.tsx";
import { NoteForm } from "./NoteForm.tsx";
import { NoteNotFoundState } from "./NoteNotFoundState.tsx";

export interface NoteEditorViewProps {
  state: NoteEditorState;
  listHref?: string;
  detailHref?: string;
  query?: string | null;
  onSubmit?: (values: NoteFormValues) => void | Promise<void>;
  onCancel?: () => void;
  onRetryLoad?: () => void;
  onValuesChange?: (values: NoteFormValues) => void;
}

const BACK_LINK_CLASS =
  "inline-flex min-h-[44px] min-w-0 items-center break-words rounded-sm py-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2";

/**
 * Tampilan presentational halaman buat/ubah catatan. Mode edit menampilkan
 * skeleton selama memuat data server, state not-found generik untuk 404, dan
 * ErrorState dengan Coba lagi untuk 5xx/jaringan. Form hanya dirender saat
 * data siap sehingga nilai awal berasal dari server dan input lokal tidak
 * pernah di-reset saat submit gagal.
 */
export function NoteEditorView({
  state,
  listHref = "/notes",
  detailHref,
  onSubmit,
  onCancel,
  onRetryLoad,
  onValuesChange,
}: NoteEditorViewProps) {
  if (state.phase === "guard-check" || state.phase === "loading") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-4">
        <LoadingState label="Memuat catatan..." variant="form" />
      </div>
    );
  }

  if (state.phase === "not-found") {
    return <NoteNotFoundState backHref={listHref} />;
  }

  if (state.phase === "error") {
    return (
      <ErrorState
        title="Gagal memuat catatan"
        message={state.error?.message ?? NOTE_UI_MESSAGES.loadFailed}
        onRetry={onRetryLoad}
        backHref={listHref}
        backLabel="Kembali ke daftar"
      />
    );
  }

  if (state.phase === "unauthorized") {
    return null;
  }

  const isCreate = state.mode === "create";
  const heading = isCreate ? "Catatan baru" : "Ubah catatan";
  const backHref = !isCreate && detailHref ? detailHref : listHref;
  const backLabel = isCreate ? "Kembali ke daftar" : "Kembali ke detail";
  const pending = state.submitPhase === "submitting";

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <div className="flex w-full min-w-0 flex-col gap-2">
        <Link href={backHref} className={BACK_LINK_CLASS}>
          {backLabel}
        </Link>
        <h1
          id="note-editor-heading"
          className="min-w-0 break-words text-2xl font-semibold tracking-tight text-slate-900 [overflow-wrap:anywhere] sm:text-3xl"
        >
          {heading}
        </h1>
      </div>

      <section
        aria-labelledby="note-editor-heading"
        className="flex w-full min-w-0 flex-col gap-4 rounded-lg border border-slate-200 bg-white px-4 py-5 sm:px-6 sm:py-6"
      >
        {state.submitPhase === "success" ? (
          <p
            role="status"
            aria-live="polite"
            className="min-w-0 break-words text-sm text-slate-700"
          >
            Catatan berhasil disimpan. Mengalihkan ke detail…
          </p>
        ) : null}
        <NoteForm
          initialValues={state.initialValues}
          onSubmit={onSubmit ?? (() => {})}
          onCancel={onCancel}
          onValuesChange={onValuesChange}
          submitLabel={isCreate ? "Simpan" : "Simpan perubahan"}
          pendingLabel="Menyimpan…"
          pendingStatusLabel="Menyimpan catatan…"
          cancelLabel="Batal"
          pending={pending}
          fieldErrors={state.fieldErrors}
          formError={state.formError}
          idPrefix={isCreate ? "note" : "ubah"}
        />
      </section>
    </div>
  );
}

export default NoteEditorView;
