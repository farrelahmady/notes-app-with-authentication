import type { ReactNode, Ref } from "react";
import { ErrorMessage } from "../ErrorMessage.tsx";

export interface FormErrorProps {
  id?: string;
  message?: ReactNode;
  className?: string;
  elementRef?: Ref<HTMLDivElement>;
}

/**
 * Alias kompatibel untuk `ErrorMessage` di form auth. Tidak ada implementasi
 * kedua: seluruh perilaku alert/aria-live/escape berasal dari ErrorMessage.
 */
export function FormError({ id, message, className, elementRef }: FormErrorProps) {
  return (
    <ErrorMessage
      id={id}
      message={message}
      className={className}
      elementRef={elementRef}
    />
  );
}

export default FormError;
