import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface SubmitButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  loading?: boolean;
  loadingLabel?: ReactNode;
}

/**
 * Tombol submit utama full-width dengan target sentuh minimal 44px, status
 * loading/disabled, dan aria-busy selama request berlangsung.
 */
export function SubmitButton({
  loading = false,
  loadingLabel,
  disabled,
  children,
  className,
  ...rest
}: SubmitButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  return (
    <button
      type="submit"
      disabled={isDisabled}
      aria-busy={loading ? "true" : undefined}
      className={`inline-flex min-h-[44px] w-full items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {loading ? (loadingLabel ?? children) : children}
    </button>
  );
}

export default SubmitButton;
