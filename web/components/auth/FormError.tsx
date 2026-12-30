import type { ReactNode, Ref } from "react";

export interface FormErrorProps {
  id?: string;
  message?: ReactNode;
  className?: string;
  elementRef?: Ref<HTMLDivElement>;
}

/**
 * Ringkasan error form. Hanya merender teks biasa (React meng-escape HTML);
 * role="alert" + aria-live memastikan perubahan error diumumkan pembaca layar.
 */
export function FormError({ id, message, className, elementRef }: FormErrorProps) {
  if (message === null || message === undefined || message === "") {
    return null;
  }
  return (
    <div
      ref={elementRef}
      id={id}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      tabIndex={elementRef ? -1 : undefined}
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
