import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { FormField } = await import("../components/auth/FormField.tsx");
const { FormError } = await import("../components/auth/FormError.tsx");
const { NoticeBanner } = await import("../components/auth/NoticeBanner.tsx");
const { SubmitButton } = await import("../components/auth/SubmitButton.tsx");
const { RegisterForm } = await import("../components/auth/RegisterForm.tsx");

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

test("FormField merender label terlihat, tipe input sesuai, atribut aksesibilitas, dan error terhubung", () => {
  const emailMarkup = render(FormField, {
    id: "register-email",
    name: "email",
    label: "Email",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    value: "",
    onChange: () => {},
  });
  assert.match(emailMarkup, /<label[^>]*for="register-email"[^>]*>Email<\/label>/);
  assert.match(emailMarkup, /id="register-email"/);
  assert.match(emailMarkup, /type="email"/);
  assert.match(emailMarkup, /autocomplete="email"/i);
  assert.match(emailMarkup, /inputmode="email"/i);
  assert.match(emailMarkup, /min-h-\[44px\]/);
  assert.doesNotMatch(emailMarkup, /aria-invalid/);
  assert.doesNotMatch(emailMarkup, /aria-describedby/);

  const passwordMarkup = render(FormField, {
    id: "register-password",
    name: "password",
    label: "Kata sandi",
    type: "password",
    autoComplete: "new-password",
    value: "",
    onChange: () => {},
    error: "Kata sandi minimal 8 karakter.",
    disabled: true,
  });
  assert.match(passwordMarkup, /<label[^>]*for="register-password"[^>]*>Kata sandi<\/label>/);
  assert.match(passwordMarkup, /type="password"/);
  assert.match(passwordMarkup, /autocomplete="new-password"/i);
  assert.match(passwordMarkup, /aria-invalid="true"/);
  assert.match(passwordMarkup, /aria-describedby="register-password-error"/);
  assert.match(passwordMarkup, /id="register-password-error"/);
  assert.match(passwordMarkup, /role="alert"/);
  assert.match(passwordMarkup, /disabled=""/);
  assert.match(passwordMarkup, /aria-busy="true"/);
  assert.match(passwordMarkup, /Kata sandi minimal 8 karakter\./);
});

test("FormField menggabungkan hint dan error pada aria-describedby", () => {
  const markup = render(FormField, {
    id: "password",
    name: "password",
    label: "Kata sandi",
    type: "password",
    value: "",
    onChange: () => {},
    hint: "Minimal 8 karakter",
    error: "Terlalu pendek",
  });
  assert.match(markup, /aria-describedby="password-hint password-error"/);
  assert.match(markup, /id="password-hint"/);
  assert.match(markup, /id="password-error"/);
});

test("FormError memakai role alert/aria-live dan meng-escape HTML", () => {
  assert.equal(render(FormError, { message: null }), "");
  assert.equal(render(FormError, { message: "" }), "");
  const markup = render(FormError, {
    id: "form-error",
    message: "<script>alert(1)</script>",
  });
  assert.match(markup, /id="form-error"/);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /aria-live="assertive"/);
  assert.ok(!markup.includes("<script>"));
  assert.ok(markup.includes("&lt;script&gt;"));
});

test("NoticeBanner memakai role status untuk info dan role alert untuk peringatan", () => {
  const info = render(NoticeBanner, { tone: "info", children: "Registrasi berhasil." });
  assert.match(info, /role="status"/);
  assert.match(info, /aria-live="polite"/);

  const success = render(NoticeBanner, { tone: "success", children: "Registrasi berhasil." });
  assert.match(success, /role="status"/);

  const warning = render(NoticeBanner, {
    tone: "warning",
    children: "Sesi tidak dapat diverifikasi.",
  });
  assert.match(warning, /role="alert"/);
  assert.match(warning, /aria-live="assertive"/);

  const explicit = render(NoticeBanner, {
    tone: "warning",
    role: "status",
    children: "Tetap tampil.",
  });
  assert.match(explicit, /role="status"/);
});

test("SubmitButton memiliki target sentuh 44px, status loading, disabled, dan aria-busy", () => {
  const idle = render(SubmitButton, { children: "Daftar" });
  assert.match(idle, /type="submit"/);
  assert.match(idle, /min-h-\[44px\]/);
  assert.match(idle, /w-full/);
  assert.match(idle, /focus-visible:ring-2/);
  assert.match(idle, />Daftar</);
  assert.doesNotMatch(idle, /aria-busy/);
  assert.doesNotMatch(idle, /disabled=""/);

  const loading = render(SubmitButton, {
    loading: true,
    loadingLabel: "Mendaftar…",
    children: "Daftar",
  });
  assert.match(loading, /disabled=""/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, />Mendaftar…</);
  assert.ok(!loading.includes(">Daftar<"));
});

test("RegisterForm SSR merender form aksesibel dan tanpa nilai password awal", () => {
  globalThis.__authTestNavigations = [];
  globalThis.__authTestRefreshes = 0;
  const markup = render(RegisterForm, { next: "/notes/42?tab=all" });

  assert.match(markup, /<form[^>]*novalidate=""/i);
  assert.doesNotMatch(markup, /aria-busy/);
  assert.match(markup, /<label[^>]*for="register-email"[^>]*>Email<\/label>/);
  assert.match(markup, /id="register-email"[^>]*type="email"/);
  assert.match(markup, /autocomplete="email"/i);
  assert.match(markup, /inputmode="email"/i);
  assert.match(markup, /<label[^>]*for="register-password"[^>]*>Kata sandi<\/label>/);
  assert.match(markup, /id="register-password"[^>]*type="password"/);
  assert.match(markup, /autocomplete="new-password"/i);
  assert.match(markup, /minlength="8"/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Daftar<\/button>/);
  assert.doesNotMatch(markup, /href=/);
  assert.match(markup, /value=""/);
  assert.ok(!markup.includes("https://evil.example"));

  const unsafe = render(RegisterForm, { next: "https://evil.example/steal" });
  assert.ok(!unsafe.includes("evil.example"));
});

test("RegisterForm dan komponen bersama tidak memakai storage, cookie, URL password, atau log", async () => {
  const registerFormSource = await readFile(
    new URL("../components/auth/RegisterForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(registerFormSource, /event\.preventDefault\(\)/);
  assert.match(registerFormSource, /createSubmitGuard\(\)/);
  assert.match(registerFormSource, /guardRef\.current\.locked/);
  assert.match(registerFormSource, /guardRef\.current\.run/);
  assert.match(registerFormSource, /router\.replace\(destination\)/);
  assert.match(registerFormSource, /router\.refresh\(\)/);
  assert.match(registerFormSource, /disabled=\{submitting\}/);
  assert.match(registerFormSource, /loading=\{submitting\}/);

  const files = [
    "../components/auth/RegisterForm.tsx",
    "../components/auth/FormField.tsx",
    "../components/auth/FormError.tsx",
    "../components/auth/NoticeBanner.tsx",
    "../components/auth/SubmitButton.tsx",
    "../lib/auth/register-flow.ts",
    "../lib/auth/form-validation.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage/);
    assert.doesNotMatch(source, /sessionStorage/);
    assert.doesNotMatch(source, /document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
  }
});
