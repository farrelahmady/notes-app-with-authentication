"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AUTH_MESSAGES,
  hasFieldErrors,
  validateRegisterFields,
  type AuthFieldErrors,
} from "../../lib/auth/form-validation.ts";
import { sanitizeNextPath } from "../../lib/auth/redirect.ts";
import { submitRegistration } from "../../lib/auth/register-flow.ts";
import { createSubmitGuard } from "../../lib/auth/submit-guard.ts";
import { ErrorMessage } from "../ErrorMessage.tsx";
import { FormField } from "./FormField.tsx";
import { SubmitButton } from "./SubmitButton.tsx";

export interface RegisterFormProps {
  next?: string | null;
}

/**
 * Form registrasi client: validasi lokal, cegah submit ganda/full reload,
 * nonaktifkan field + aria-busy selama request, petakan error 400/409/5xx/
 * network, lalu cek status sesi setelah 2xx untuk menentukan redirect.
 */
export function RegisterForm({ next }: RegisterFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const guardRef = useRef(createSubmitGuard());
  const emailRef = useRef<HTMLInputElement | null>(null);

  const safeNext = sanitizeNextPath(next ?? undefined);

  useEffect(() => {
    if (fieldErrors.email) {
      emailRef.current?.focus();
    }
  }, [fieldErrors.email]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || guardRef.current.locked) {
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const localErrors = validateRegisterFields({ email, password });
    if (hasFieldErrors(localErrors)) {
      setFieldErrors(localErrors);
      return;
    }

    await guardRef.current.run(async () => {
      setSubmitting(true);
      try {
        const result = await submitRegistration({
          values: { email, password },
          next: safeNext,
          navigate: (destination) => {
            router.replace(destination);
            router.refresh();
          },
        });

        if (result.kind === "validation-error") {
          setFieldErrors(result.fieldErrors);
          setFormError(result.formError ?? AUTH_MESSAGES.validationSummary);
          return;
        }
        if (result.kind === "submit-error") {
          setFieldErrors(result.fieldErrors);
          setFormError(result.formError);
          return;
        }

        // Password tidak ditampilkan ulang setelah pendaftaran berhasil.
        setPassword("");
      } finally {
        setSubmitting(false);
      }
    });
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <ErrorMessage id="register-form-error" message={formError} />
      <form
        noValidate
        onSubmit={handleSubmit}
        aria-busy={submitting ? "true" : undefined}
        aria-describedby={formError ? "register-form-error" : undefined}
        className="flex w-full min-w-0 flex-col gap-4"
      >
        <FormField
          id="register-email"
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="nama@contoh.com"
          value={email}
          onChange={setEmail}
          error={fieldErrors.email}
          disabled={submitting}
          inputRef={emailRef}
          required
        />
        <FormField
          id="register-password"
          name="password"
          label="Kata sandi"
          type="password"
          autoComplete="new-password"
          minLength={8}
          placeholder="Minimal 8 karakter"
          value={password}
          onChange={setPassword}
          error={fieldErrors.password}
          disabled={submitting}
          required
        />
        <SubmitButton
          loading={submitting}
          loadingLabel="Mendaftar…"
          disabled={submitting}
        >
          Daftar
        </SubmitButton>
      </form>
    </div>
  );
}

export default RegisterForm;
