import type { InputHTMLAttributes, Ref } from "react";
import { ErrorMessage } from "../ErrorMessage.tsx";

export interface FormFieldProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "id" | "name" | "value" | "onChange" | "type"
  > {
  id: string;
  name: string;
  label: string;
  type: "email" | "password" | "text";
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * Field input berlabel terlihat dengan error inline yang terhubung melalui
 * aria-describedby dan aria-invalid. Dipakai ulang oleh form login/register.
 */
export function FormField({
  id,
  name,
  label,
  type,
  value,
  onChange,
  error,
  hint,
  disabled,
  className,
  inputRef,
  ...rest
}: FormFieldProps) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <label
        htmlFor={id}
        className="text-sm font-medium text-slate-900"
      >
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy || undefined}
        aria-busy={disabled ? "true" : undefined}
        className={`min-h-[44px] w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500${error ? " border-red-500" : ""}${className ? ` ${className}` : ""}`}
        {...rest}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-slate-600">
          {hint}
        </p>
      ) : null}
      {error ? (
        <ErrorMessage
          id={errorId}
          message={error}
          className="min-w-0 break-words text-sm text-red-700 [overflow-wrap:anywhere]"
        />
      ) : null}
    </div>
  );
}

export default FormField;
