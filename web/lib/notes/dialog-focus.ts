export const DIALOG_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export type DialogKeyAction =
  | "close"
  | "focus-first"
  | "focus-last"
  | "focus-panel"
  | null;

export interface DialogKeyInput {
  key: string;
  shiftKey?: boolean;
  pending?: boolean;
  focusableCount: number;
  activeIndex: number;
}

/**
 * Logika murni keyboard dialog modal: Escape menutup saat tidak pending, dan
 * Tab/Shift+Tab memutar fokus di dalam daftar kontrol dialog (focus trap).
 */
export function resolveDialogKeyAction(input: DialogKeyInput): DialogKeyAction {
  if (input.key === "Escape") {
    return input.pending ? null : "close";
  }
  if (input.key !== "Tab") {
    return null;
  }

  const count = Math.max(0, Math.floor(input.focusableCount));
  if (count === 0) {
    return "focus-panel";
  }
  if (input.activeIndex < 0 || input.activeIndex >= count) {
    return input.shiftKey ? "focus-last" : "focus-first";
  }
  if (input.shiftKey && input.activeIndex === 0) {
    return "focus-last";
  }
  if (!input.shiftKey && input.activeIndex === count - 1) {
    return "focus-first";
  }
  return null;
}
