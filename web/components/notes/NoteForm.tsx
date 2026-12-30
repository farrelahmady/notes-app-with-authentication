"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ErrorMessage } from "../ErrorMessage.tsx";
import {
  NOTE_FORM_MESSAGES,
  hasNoteFieldErrors,
  prepareNoteSubmission,
  type NoteFieldErrors,
  type NoteFormValues,
} from "../../lib/notes/note-form-validation.ts";

export interface NoteFormProps {
  initialValues?: Partial<NoteFormValues>;
  onSubmit: (values: NoteFormValues) => void | Promise<void>;
  onCancel?: () => void;
  onValuesChange?: (values: NoteFormValues) => void;
  submitLabel?: string;
  pendingLabel?: string;
  pendingStatusLabel?: string;
  cancelLabel?: string;
  pending?: boolean;
  submitting?: boolean;
  fieldErrors?: NoteFieldErrors;
  formError?: string | null;
  disabled?: boolean;
  idPrefix?: string;
  className?: string;
}

const PRIMARY_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

const SECONDARY_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

const FIELD_CLASS =
  "w-full min-w-0 rounded-md border bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500";

/**
 * Form catatan reusable untuk create/edit. Label terhubung programatik,
 * judul wajib diisi (required) sedangkan isi boleh kosong sesuai kontrak
 * NoteWriteRequest, validasi klien memblokir submit tidak valid sebelum
 * memanggil onSubmit, error field/form terhubung lewat aria-*, dan semua
 * kontrol dinonaktifkan selama pending.
 */
export function NoteForm({
  initialValues,
  onSubmit,
  onCancel,
  onValuesChange,
  submitLabel = "Simpan",
  pendingLabel = "Menyimpan…",
  pendingStatusLabel = "Menyimpan catatan…",
  cancelLabel = "Batal",
  pending = false,
  submitting = false,
  fieldErrors,
  formError = null,
  disabled = false,
  idPrefix = "note",
  className,
}: NoteFormProps) {
  const [title, setTitle] = useState(initialValues?.title ?? "");
  const [content, setContent] = useState(initialValues?.content ?? "");
  const [localErrors, setLocalErrors] = useState<NoteFieldErrors>({});
  const [localFormError, setLocalFormError] = useState<string | null>(null);
  const [internalPending, setInternalPending] = useState(false);
  const submitLockRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const formErrorRef = useRef<HTMLDivElement | null>(null);

  const isPending = Boolean(pending || submitting || internalPending);
  const isDisabled = isPending || disabled;

  const titleId = `${idPrefix}-title`;
  const titleErrorId = `${titleId}-error`;
  const contentId = `${idPrefix}-content`;
  const contentHintId = `${contentId}-hint`;
  const contentErrorId = `${contentId}-error`;
  const formErrorId = `${idPrefix}-form-error`;

  const effectiveFieldErrors: NoteFieldErrors = {
    title: fieldErrors?.title ?? localErrors.title,
    content: fieldErrors?.content ?? localErrors.content,
  };
  const hasFieldError = hasNoteFieldErrors(effectiveFieldErrors);
  const summaryMessage =
    formError ??
    localFormError ??
    (hasFieldError ? NOTE_FORM_MESSAGES.validationSummary : null);

  const titleDescribedBy = effectiveFieldErrors.title ? titleErrorId : undefined;
  const contentDescribedBy = effectiveFieldErrors.content
    ? `${contentHintId} ${contentErrorId}`
    : contentHintId;

  useEffect(() => {
    if (effectiveFieldErrors.title) {
      titleInputRef.current?.focus();
      return;
    }
    if (effectiveFieldErrors.content) {
      contentInputRef.current?.focus();
      return;
    }
    if (summaryMessage) {
      formErrorRef.current?.focus();
    }
  }, [
    effectiveFieldErrors.title,
    effectiveFieldErrors.content,
    summaryMessage,
  ]);

  function updateValues(nextTitle: string, nextContent: string) {
    setTitle(nextTitle);
    setContent(nextContent);
    onValuesChange?.({ title: nextTitle, content: nextContent });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isDisabled || submitLockRef.current) {
      return;
    }

    const check = prepareNoteSubmission({ title, content });
    if (!check.valid) {
      setLocalErrors(check.fieldErrors);
      setLocalFormError(check.formError);
      return;
    }

    setLocalErrors({});
    setLocalFormError(null);
    submitLockRef.current = true;
    try {
      const result = onSubmit({
        title: check.payload.title,
        content: check.payload.content,
      });
      if (typeof result === "object") {
        setInternalPending(true);
        try {
          await result;
        } catch {
          setLocalFormError(NOTE_FORM_MESSAGES.submitFailed);
        } finally {
          setInternalPending(false);
        }
      }
    } catch {
      setLocalFormError(NOTE_FORM_MESSAGES.submitFailed);
    } finally {
      submitLockRef.current = false;
    }
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      aria-busy={isPending ? "true" : undefined}
      aria-describedby={summaryMessage ? formErrorId : undefined}
      className={`flex w-full min-w-0 flex-col gap-4${className ? ` ${className}` : ""}`}
    >
      <ErrorMessage
        id={formErrorId}
        message={summaryMessage}
        elementRef={formErrorRef}
      />

      <div className="flex w-full min-w-0 flex-col gap-1.5">
        <label
          htmlFor={titleId}
          className="text-sm font-medium text-slate-900"
        >
          Judul
        </label>
        <input
          ref={titleInputRef}
          id={titleId}
          name="title"
          type="text"
          value={title}
          onChange={(event) => {
            updateValues(event.target.value, content);
            if (localErrors.title) {
              setLocalErrors((previous) => ({ ...previous, title: undefined }));
            }
            if (localFormError) {
              setLocalFormError(null);
            }
          }}
          required
          autoComplete="off"
          disabled={isDisabled}
          aria-invalid={effectiveFieldErrors.title ? "true" : undefined}
          aria-describedby={titleDescribedBy}
          className={`min-h-[44px] ${FIELD_CLASS}${
            effectiveFieldErrors.title ? " border-red-500" : " border-slate-300"
          }`}
        />
        {effectiveFieldErrors.title ? (
          <ErrorMessage
            id={titleErrorId}
            message={effectiveFieldErrors.title}
            className="min-w-0 break-words text-sm text-red-700 [overflow-wrap:anywhere]"
          />
        ) : null}
      </div>

      <div className="flex w-full min-w-0 flex-col gap-1.5">
        <label
          htmlFor={contentId}
          className="text-sm font-medium text-slate-900"
        >
          Isi
        </label>
        <textarea
          ref={contentInputRef}
          id={contentId}
          name="content"
          value={content}
          onChange={(event) => {
            updateValues(title, event.target.value);
            if (localErrors.content) {
              setLocalErrors((previous) => ({ ...previous, content: undefined }));
            }
            if (localFormError) {
              setLocalFormError(null);
            }
          }}
          rows={8}
          disabled={isDisabled}
          aria-invalid={effectiveFieldErrors.content ? "true" : undefined}
          aria-describedby={contentDescribedBy}
          className={`min-h-40 resize-y ${FIELD_CLASS}${
            effectiveFieldErrors.content
              ? " border-red-500"
              : " border-slate-300"
          }`}
        />
        <p id={contentHintId} className="min-w-0 break-words text-xs text-slate-600">
          Isi boleh kosong dan disimpan apa adanya.
        </p>
        {effectiveFieldErrors.content ? (
          <ErrorMessage
            id={contentErrorId}
            message={effectiveFieldErrors.content}
            className="min-w-0 break-words text-sm text-red-700 [overflow-wrap:anywhere]"
          />
        ) : null}
      </div>

      {isPending ? (
        <p role="status" aria-live="polite" className="min-w-0 text-sm text-slate-600">
          {pendingStatusLabel}
        </p>
      ) : null}

      <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button
          type="submit"
          disabled={isDisabled}
          aria-busy={isPending ? "true" : undefined}
          className={PRIMARY_BUTTON_CLASS}
        >
          {isPending ? pendingLabel : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={isPending}
          className={SECONDARY_BUTTON_CLASS}
        >
          {cancelLabel}
        </button>
      </div>
    </form>
  );
}

export default NoteForm;
