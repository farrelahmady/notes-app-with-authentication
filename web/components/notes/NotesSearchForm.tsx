import type { Ref } from "react";
import { ErrorMessage } from "../ErrorMessage.tsx";
import {
  NOTES_MESSAGES,
  NOTES_SEARCH_COUNTER_THRESHOLD,
  NOTES_SEARCH_MAX_LENGTH,
  countSearchCharacters,
} from "../../lib/notes/search.ts";

export interface NotesSearchFormProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  validationError?: string | null;
  submitting?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

const INPUT_ID = "cari-catatan";
const HINT_ID = "cari-catatan-hint";
const ERROR_ID = "cari-catatan-error";

export function NotesSearchForm({
  value,
  onChange,
  onSubmit,
  onClear,
  validationError,
  submitting = false,
  disabled = false,
  inputRef,
}: NotesSearchFormProps) {
  const characterCount = countSearchCharacters(value);
  const showCounter = characterCount >= NOTES_SEARCH_COUNTER_THRESHOLD;
  const describedBy = validationError
    ? `${HINT_ID} ${ERROR_ID}`
    : HINT_ID;
  const submitDisabled = submitting || disabled;

  return (
    <form
      role="search"
      aria-label="Pencarian catatan"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label
            htmlFor={INPUT_ID}
            className="text-sm font-medium text-slate-900"
          >
            Cari catatan
          </label>
          <input
            ref={inputRef}
            id={INPUT_ID}
            name={INPUT_ID}
            type="text"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            autoComplete="off"
            placeholder="Cari di judul dan isi..."
            aria-invalid={validationError ? "true" : undefined}
            aria-describedby={describedBy}
            className={`min-h-[44px] w-full min-w-0 flex-1 rounded-md border bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 ${
              validationError ? "border-red-500" : "border-slate-300"
            }`}
          />
          <p
            id={HINT_ID}
            className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-slate-600"
          >
            <span>Maks. {NOTES_SEARCH_MAX_LENGTH} karakter</span>
            {showCounter ? (
              <span className="font-medium text-slate-700">
                {characterCount}/{NOTES_SEARCH_MAX_LENGTH}
              </span>
            ) : null}
          </p>
          {validationError ? (
            <ErrorMessage
              id={ERROR_ID}
              message={validationError}
              className="min-w-0 break-words text-sm text-red-700 [overflow-wrap:anywhere]"
            />
          ) : null}
        </div>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row">
          <button
            type="submit"
            disabled={submitDisabled}
            aria-busy={submitting ? "true" : undefined}
            className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            Cari
          </button>
          {value.length > 0 ? (
            <button
              type="button"
              onClick={onClear}
              aria-label={NOTES_MESSAGES.clearSearch}
              className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto"
            >
              {NOTES_MESSAGES.clearSearch}
            </button>
          ) : null}
        </div>
      </div>
    </form>
  );
}

export default NotesSearchForm;
