import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: AuthLayout } = await import("../app/(auth)/layout.tsx");
const { default: LoginPage } = await import("../app/(auth)/login/page.tsx");
const { default: RegisterPage } = await import(
  "../app/(auth)/register/page.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { ProtectedShell } = await import(
  "../components/auth/ProtectedShell.tsx"
);
const { LoginForm } = await import("../components/auth/LoginForm.tsx");
const { RegisterForm } = await import("../components/auth/RegisterForm.tsx");
const { FormField } = await import("../components/auth/FormField.tsx");
const { FormError } = await import("../components/auth/FormError.tsx");
const { NoticeBanner } = await import("../components/auth/NoticeBanner.tsx");
const { SubmitButton } = await import("../components/auth/SubmitButton.tsx");
const { LogoutButton } = await import("../components/auth/LogoutButton.tsx");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  globalThis.__authTestRefreshes = 0;
});

const AUTHENTICATED_USER = {
  id: "user-1",
  email: "alamat.email.panjang.sekali@example-domain.test",
};

const VIEWPORTS = [
  { name: "320x568", width: 320, height: 568 },
  { name: "375x667", width: 375, height: 667 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1440x900", width: 1440, height: 900 },
];

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function assertInteractiveFocusVisible(markup, label) {
  const interactiveTags = markup.match(/<(?:a|button|input)\b[^>]*>/g) ?? [];
  assert.ok(interactiveTags.length > 0, `${label} harus memiliki kontrol interaktif`);
  for (const tag of interactiveTags) {
    assert.match(
      tag,
      /focus-visible:ring-2/,
      `${label} kontrol harus memiliki focus-visible jelas: ${tag}`,
    );
  }
}

function assertFormAccessible(markup, prefix) {
  assert.match(markup, /<form[^>]*novalidate=""/i);
  const labels = [
    ...markup.matchAll(/<label\b[^>]*for="([^"]+)"[^>]*>([^<]+)<\/label>/g),
  ];
  assert.equal(labels.length, 2, `${prefix} harus memiliki dua label terlihat`);
  const labelIds = new Set(labels.map((match) => match[1]));
  assert.ok(labelIds.has(`${prefix}-email`));
  assert.ok(labelIds.has(`${prefix}-password`));
  for (const [, id, text] of labels) {
    assert.ok(text.trim().length > 0, `label ${id} harus berisi teks terlihat`);
  }

  const inputs = markup.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2, `${prefix} harus memiliki dua input`);
  for (const input of inputs) {
    const id = input.match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id, `input harus memiliki id: ${input}`);
    assert.ok(labelIds.has(id), `input ${id} harus memiliki label terhubung`);
    assert.match(input, /min-h-\[44px\]/);
    assert.match(input, /w-full/);
    assert.match(input, /min-w-0/);
    assert.match(input, /focus-visible:ring-2/);
    assert.match(input, /autocomplete=/i);
  }
  assert.match(markup, /<input[^>]*id="[^"]*-password"[^>]*type="password"/);
  assert.match(markup, /<input[^>]*id="[^"]*-password"[^>]*minlength="8"/i);

  const buttons = markup.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(buttons.length, 1);
  assert.match(buttons[0], /type="submit"/);
  assert.match(buttons[0], /min-h-\[44px\]/);
  assert.match(buttons[0], /w-full/);
  assert.match(buttons[0], /focus-visible:ring-2/);
  assert.doesNotMatch(markup, /aria-busy/);
}

test("audit responsif: layout fluid 320x568, 375x667, 768x1024, 1280x800, dan 1440x900 tanpa lebar tetap atau overflow horizontal", async () => {
  const authLayout = renderToStaticMarkup(
    React.createElement(
      AuthLayout,
      null,
      React.createElement("p", null, "Isi"),
    ),
  );
  assert.match(authLayout, /min-h-dvh/);
  assert.match(authLayout, /w-full/);
  assert.match(authLayout, /overflow-x-hidden/);
  assert.match(authLayout, /overflow-y-auto/);
  assert.match(authLayout, /px-4/);
  assert.match(authLayout, /sm:px-6/);
  assert.match(authLayout, /max-w-md/);
  assert.match(authLayout, /min-w-0/);
  assert.match(authLayout, /rounded-2xl/);

  const protectedShell = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(ProtectedShell),
    ),
  );
  assert.match(protectedShell, /min-h-dvh/);
  assert.match(protectedShell, /w-full/);
  assert.match(protectedShell, /overflow-x-hidden/);
  assert.match(protectedShell, /max-w-5xl/);
  assert.match(protectedShell, /min-w-0/);
  assert.match(protectedShell, /px-4/);
  assert.match(protectedShell, /sm:px-6/);
  assert.match(protectedShell, /flex-col/);
  assert.match(protectedShell, /sm:flex-row/);
  assert.match(protectedShell, /break-all/);
  assert.match(protectedShell, /sm:w-auto/);
  assert.match(protectedShell, /min-h-\[44px\]/);

  const loginForm = render(LoginForm, { next: "/notes" });
  const registerForm = render(RegisterForm, { next: "/notes" });
  for (const markup of [loginForm, registerForm]) {
    assert.match(markup, /flex w-full min-w-0 flex-col/);
    assert.match(markup, /w-full min-w-0/);
    assert.match(markup, /min-h-\[44px\]/);
    assert.match(markup, /focus-visible:ring-2/);
  }

  const uiFiles = [
    "../app/(auth)/layout.tsx",
    "../app/(auth)/login/page.tsx",
    "../app/(auth)/register/page.tsx",
    "../app/(protected)/layout.tsx",
    "../app/(protected)/notes/page.tsx",
    "../components/auth/FormField.tsx",
    "../components/auth/FormError.tsx",
    "../components/auth/NoticeBanner.tsx",
    "../components/auth/SubmitButton.tsx",
    "../components/auth/LoginForm.tsx",
    "../components/auth/RegisterForm.tsx",
    "../components/auth/LogoutButton.tsx",
    "../components/auth/ProtectedShell.tsx",
    "../app/globals.css",
  ];
  for (const relative of uiFiles) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
      `${relative} tidak boleh memakai lebar tetap berbasis piksel`,
    );
    assert.doesNotMatch(
      source,
      /whitespace-nowrap/,
      `${relative} tidak boleh memaksa teks panjang overflow horizontal`,
    );
  }

  for (const viewport of VIEWPORTS) {
    const isAtLeastSm = viewport.width >= 640;
    const outerHorizontalPadding = isAtLeastSm ? 24 : 16;
    const authCardPadding = isAtLeastSm ? 32 : 20;
    const availableWidth = viewport.width - outerHorizontalPadding * 2;
    const authCardWidth = Math.min(448, availableWidth);
    const authContentWidth = authCardWidth - authCardPadding * 2;
    const protectedContentWidth =
      Math.min(1024, viewport.width) - outerHorizontalPadding * 2;

    assert.ok(authCardWidth <= viewport.width, `auth ${viewport.name}`);
    assert.ok(authContentWidth >= 44, `auth content ${viewport.name}`);
    assert.ok(protectedContentWidth >= 44, `protected ${viewport.name}`);
    assert.ok(
      protectedContentWidth <= viewport.width,
      `protected tidak overflow ${viewport.name}`,
    );
    assert.ok(availableWidth > 0);
    assert.ok(viewport.height > 0);
  }

  const globalsCss = await readFile(
    new URL("../app/globals.css", import.meta.url),
    "utf8",
  );
  assert.match(globalsCss, /@import "tailwindcss"/);
  assert.doesNotMatch(globalsCss, /\b(?:min-)?width:\s*\d{3,}px/);
});

test("audit aksesibilitas: label, focus-visible, aria-invalid/describedby, alert/live, dan aria-busy", async () => {
  const loginForm = render(LoginForm, { next: "/notes/42?tab=all" });
  const registerForm = render(RegisterForm, { next: "/notes/42?tab=all" });
  assertFormAccessible(loginForm, "login");
  assertFormAccessible(registerForm, "register");
  assertInteractiveFocusVisible(loginForm, "LoginForm");
  assertInteractiveFocusVisible(registerForm, "RegisterForm");

  const fieldMarkup = render(FormField, {
    id: "field-password",
    name: "password",
    label: "Kata sandi",
    type: "password",
    autoComplete: "current-password",
    value: "",
    onChange: () => {},
    hint: "Minimal 8 karakter",
    error: "Kata sandi minimal 8 karakter.",
    disabled: true,
  });
  assert.match(fieldMarkup, /<label[^>]*for="field-password"[^>]*>Kata sandi<\/label>/);
  assert.match(fieldMarkup, /aria-invalid="true"/);
  assert.match(fieldMarkup, /aria-describedby="field-password-hint field-password-error"/);
  assert.match(fieldMarkup, /aria-busy="true"/);
  assert.match(fieldMarkup, /disabled=""/);
  assert.match(fieldMarkup, /focus-visible:ring-2/);
  assert.match(fieldMarkup, /role="alert"/);
  assert.match(fieldMarkup, /aria-live="assertive"/);
  const ids = new Set(
    [...fieldMarkup.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]),
  );
  for (const referencedId of [
    "field-password-hint",
    "field-password-error",
  ]) {
    assert.ok(
      ids.has(referencedId),
      `aria-describedby harus menunjuk id yang ada: ${referencedId}`,
    );
  }

  const formError = render(FormError, {
    id: "form-error",
    message: "Data belum valid.",
  });
  assert.match(formError, /role="alert"/);
  assert.match(formError, /aria-live="assertive"/);
  assert.match(formError, /aria-atomic="true"/);

  const infoBanner = render(NoticeBanner, {
    tone: "info",
    children: "Registrasi berhasil.",
  });
  assert.match(infoBanner, /role="status"/);
  assert.match(infoBanner, /aria-live="polite"/);

  const warningBanner = render(NoticeBanner, {
    tone: "warning",
    children: "Sesi tidak dapat diverifikasi.",
  });
  assert.match(warningBanner, /role="alert"/);
  assert.match(warningBanner, /aria-live="assertive"/);

  const loadingButton = render(SubmitButton, {
    loading: true,
    loadingLabel: "Masuk…",
    children: "Masuk",
  });
  assert.match(loadingButton, /disabled=""/);
  assert.match(loadingButton, /aria-busy="true"/);
  assert.match(loadingButton, /min-h-\[44px\]/);
  assert.match(loadingButton, /focus-visible:ring-2/);

  const logoutMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(LogoutButton),
    ),
  );
  const logoutButton = logoutMarkup.match(/<button\b[^>]*>/)?.[0];
  assert.ok(logoutButton);
  assert.match(logoutButton, /min-h-\[44px\]/);
  assert.match(logoutButton, /focus-visible:ring-2/);
  assert.doesNotMatch(logoutMarkup, /aria-busy/);

  delete globalThis.__authTestRequestHeaders;
  globalThis.__authTestNavigations = [];
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie halaman auth tidak boleh memanggil backend");
  };
  const loginPage = renderToStaticMarkup(
    await LoginPage({
      searchParams: Promise.resolve({
        reason: "expired",
        next: "/notes/42",
      }),
    }),
  );
  const registerPage = renderToStaticMarkup(
    await RegisterPage({
      searchParams: Promise.resolve({ next: "/notes/42" }),
    }),
  );
  for (const [label, markup] of [
    ["LoginPage", loginPage],
    ["RegisterPage", registerPage],
  ]) {
    assert.match(markup, /<h1[^>]*>/);
    assert.match(markup, /<form[^>]*novalidate=""/i);
    assert.match(markup, /<label[^>]*for="[^"]+-email"[^>]*>Email<\/label>/);
    assert.match(markup, /<label[^>]*for="[^"]+-password"[^>]*>Kata sandi<\/label>/);
    assertInteractiveFocusVisible(markup, label);
    assert.doesNotMatch(markup, /aria-busy/);
  }
  assert.match(loginPage, /role="alert"/);
  assert.match(loginPage, /aria-live="assertive"/);
  assert.match(loginPage, /Sesi Anda telah berakhir/);

  const sourceChecks = [
    {
      file: "../components/auth/LoginForm.tsx",
      patterns: [
        /aria-busy=\{submitting \? "true" : undefined\}/,
        /aria-describedby=\{formError \? "login-form-error" : undefined\}/,
        /disabled=\{submitting\}/,
      ],
    },
    {
      file: "../components/auth/RegisterForm.tsx",
      patterns: [
        /aria-busy=\{submitting \? "true" : undefined\}/,
        /aria-describedby=\{formError \? "register-form-error" : undefined\}/,
        /disabled=\{submitting\}/,
      ],
    },
    {
      file: "../components/auth/LogoutButton.tsx",
      patterns: [
        /aria-busy=\{loading \? "true" : undefined\}/,
        /aria-describedby=\{error \? "logout-error" : undefined\}/,
        /disabled=\{loading\}/,
      ],
    },
    {
      file: "../components/auth/FormField.tsx",
      patterns: [
        /aria-invalid=\{error \? "true" : undefined\}/,
        /aria-describedby=\{describedBy \|\| undefined\}/,
        /aria-busy=\{disabled \? "true" : undefined\}/,
      ],
    },
    {
      file: "../components/auth/SubmitButton.tsx",
      patterns: [
        /aria-busy=\{loading \? "true" : undefined\}/,
        /disabled=\{isDisabled\}/,
      ],
    },
  ];
  for (const check of sourceChecks) {
    const source = await readFile(new URL(check.file, import.meta.url), "utf8");
    for (const pattern of check.patterns) {
      assert.match(source, pattern, `${check.file} harus cocok ${pattern}`);
    }
  }
});
