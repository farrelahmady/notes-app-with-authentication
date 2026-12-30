"use client";

import { useEffect, useRef, type RefObject } from "react";
import { ErrorMessage } from "../ErrorMessage.tsx";
import {
  DIALOG_FOCUSABLE_SELECTOR,
  resolveDialogKeyAction,
} from "../../lib/notes/dialog-focus.ts";

export interface ConfirmDeleteDialogProps {
  open?: boolean;
  noteTitle?: string | null;
  pending?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  idPrefix?: string;
}

const SECONDARY_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

const DANGER_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-red-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-800 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

function collectFocusableElements(panel: HTMLElement): HTMLElement[] {
  return Array.from(
    panel.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
  ).filter((element) => {
    if (element.hasAttribute("hidden")) {
      return false;
    }
    if (element.getAttribute("aria-hidden") === "true") {
      return false;
    }
    return element.tabIndex >= 0;
  });
}

/**
 * Dialog konfirmasi hapus modal yang accessible: role dialog, aria-modal,
 * aria-labelledby/aria-describedby, focus trap Tab/Shift+Tab, Escape/Batal
 * menutup tanpa memicu konfirmasi, fokus awal pada Batal, dan fokus kembali ke
 * tombol pemicu saat dialog ditutup. Error 5xx/jaringan tampil di dalam dialog
 * tanpa menganggap catatan sudah terhapus.
 */
export function ConfirmDeleteDialog({
  open = true,
  noteTitle,
  pending = false,
  error = null,
  onCancel,
  onConfirm,
  returnFocusRef,
  idPrefix = "confirm-delete",
}: ConfirmDeleteDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmInFlightRef = useRef(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      return;
    }
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const restoreFocusTo = returnFocusRef?.current ?? previouslyFocused;
    cancelButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel) {
        return;
      }
      const focusable = collectFocusableElements(panel);
      const activeIndex = focusable.findIndex(
        (element) => element === document.activeElement,
      );
      const action = resolveDialogKeyAction({
        key: event.key,
        shiftKey: event.shiftKey,
        pending: pendingRef.current,
        focusableCount: focusable.length,
        activeIndex,
      });

      if (action === "close") {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (action === "focus-first") {
        event.preventDefault();
        focusable[0]?.focus();
        return;
      }
      if (action === "focus-last") {
        event.preventDefault();
        focusable[focusable.length - 1]?.focus();
        return;
      }
      if (action === "focus-panel") {
        event.preventDefault();
        panel.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (restoreFocusTo && typeof restoreFocusTo.focus === "function") {
        restoreFocusTo.focus();
      }
    };
  }, [open, returnFocusRef]);

  if (!open) {
    return null;
  }

  const titleId = `${idPrefix}-title`;
  const descriptionId = `${idPrefix}-description`;
  const errorId = `${idPrefix}-error`;

  async function handleConfirm() {
    if (pending || confirmInFlightRef.current) {
      return;
    }
    confirmInFlightRef.current = true;
    try {
      await onConfirm();
    } finally {
      confirmInFlightRef.current = false;
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex min-h-dvh w-full min-w-0 items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) {
          onCancel();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={error ? `${descriptionId} ${errorId}` : descriptionId}
        aria-busy={pending ? "true" : undefined}
        tabIndex={-1}
        className="flex max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-md flex-col gap-4 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-4 shadow-xl focus:outline-none sm:p-6"
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2
            id={titleId}
            className="min-w-0 break-words text-lg font-semibold tracking-tight text-slate-900"
          >
            Hapus catatan?
          </h2>
          <p
            id={descriptionId}
            className="min-w-0 break-words text-sm text-slate-700 [overflow-wrap:anywhere]"
          >
            Catatan{" "}
            {noteTitle ? (
              <span className="font-medium text-slate-900">
                &ldquo;{noteTitle}&rdquo;
              </span>
            ) : (
              "ini"
            )}{" "}
            akan dihapus permanen dan tidak dapat dikembalikan.
          </p>
        </div>

        {error ? (
          <ErrorMessage
            id={errorId}
            message={error}
            className="min-w-0 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 [overflow-wrap:anywhere]"
          />
        ) : null}

        {pending ? (
          <p
            role="status"
            aria-live="polite"
            className="min-w-0 text-sm text-slate-600"
          >
            Menghapus…
          </p>
        ) : null}

        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={pending}
            className={SECONDARY_BUTTON_CLASS}
          >
            Batal
          </button>
          <button
            type="button"
            onClick={() => {
              void handleConfirm();
            }}
            disabled={pending}
            aria-busy={pending ? "true" : undefined}
            className={DANGER_BUTTON_CLASS}
          >
            {pending ? "Menghapus…" : "Hapus"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmDeleteDialog;
