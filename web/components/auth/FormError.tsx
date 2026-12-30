import type { ReactNode } from "react";

export interface FormErrorProps {
  id?: string;
  message?: ReactNode;
  className?: string;
}

/**
 * Ringkasan error form. Hanya merender teks biasa (React meng-escape HTML);
 * role="alert" + aria-live memastikan perubahan error diumumkan pembaca layar.
 */
export function FormError({ id, message, className }: FormErrorProps) {
  if (message === null || message === undefined || message === "") {
    return null;
  }
  return (
    <div
      id={id}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      className={
        className ??
        "w-full break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
      }
    >
      {message}
    </div>
  );
}

export default FormError;
