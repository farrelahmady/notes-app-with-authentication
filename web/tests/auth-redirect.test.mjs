import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PROTECTED_PATH,
  buildLoginUrl,
  isSafeRedirectPath,
  resolvePostLoginDestination,
  sanitizeNextPath,
} from "../lib/auth/redirect.ts";

test("sanitasi redirect menerima path relatif same-origin yang aman", () => {
  const safePaths = [
    "/notes",
    "/notes/123",
    "/notes?tab=all",
    "/notes?q=halo%20dunia#bagian",
    "/settings/profile",
  ];
  for (const path of safePaths) {
    assert.equal(isSafeRedirectPath(path), true, `should accept ${path}`);
    assert.equal(sanitizeNextPath(path), path);
    assert.equal(resolvePostLoginDestination(path), path);
  }
  assert.equal(DEFAULT_PROTECTED_PATH, "/notes");
});

test("sanitasi redirect menolak URL absolut dan skema berbahaya dengan fallback /notes", () => {
  const unsafePaths = [
    "https://evil.example/steal",
    "http://evil.example",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://evil.example/file",
    "notes",
    "",
    " /notes",
  ];
  for (const path of unsafePaths) {
    assert.equal(isSafeRedirectPath(path), false, `should reject ${path}`);
    assert.equal(sanitizeNextPath(path), "/notes");
    assert.equal(resolvePostLoginDestination(path), "/notes");
  }
  assert.equal(sanitizeNextPath(null), "/notes");
  assert.equal(sanitizeNextPath(undefined), "/notes");
  assert.equal(sanitizeNextPath(123), "/notes");
});

test("sanitasi redirect menolak protocol-relative, backslash, dan control character", () => {
  const unsafePaths = [
    "//evil.example",
    "///evil.example/path",
    "/%2f%2fevil.example",
    "/%252f%252fevil.example",
    "/notes\\evil",
    "/\\evil.example",
    "/%5cevil.example",
    "/notes\nLocation: https://evil.example",
    "/notes\r\nSet-Cookie: x=1",
    "/notes\t",
    "/notes\u0000",
    "/notes\u007f",
    "/notes%0d%0aheader",
  ];
  for (const path of unsafePaths) {
    assert.equal(isSafeRedirectPath(path), false, `should reject ${JSON.stringify(path)}`);
    assert.equal(
      sanitizeNextPath(path),
      "/notes",
      `should fallback for ${JSON.stringify(path)}`,
    );
  }
});

test("sanitasi redirect menolak /login dan /register", () => {
  const authPaths = [
    "/login",
    "/login?next=/notes",
    "/login/",
    "/login/extra",
    "/register",
    "/register?next=/notes",
    "/register/",
    "/register/extra",
    "/%6cogin",
  ];
  for (const path of authPaths) {
    assert.equal(isSafeRedirectPath(path), false, `should reject ${path}`);
    assert.equal(sanitizeNextPath(path), "/notes");
  }
});

test("sanitasi redirect memakai fallback kustom yang juga tervalidasi", () => {
  assert.equal(sanitizeNextPath("https://evil.example", "/notes/archive"), "/notes/archive");
  assert.equal(sanitizeNextPath("https://evil.example", "https://evil.example"), "/notes");
});

test("buildLoginUrl menyusun next tersanitasi dan reason yang dikenal", () => {
  assert.equal(buildLoginUrl(), "/login");
  const url = buildLoginUrl({
    next: "/notes?tab=all",
    reason: "session_expired",
  });
  const parsed = new URL(url, "https://app.example");
  assert.equal(parsed.pathname, "/login");
  assert.equal(parsed.searchParams.get("next"), "/notes?tab=all");
  assert.equal(parsed.searchParams.get("reason"), "session_expired");

  const unsafe = new URL(
    buildLoginUrl({ next: "https://evil.example", reason: "session_required" }),
    "https://app.example",
  );
  assert.equal(unsafe.searchParams.get("next"), "/notes");
  assert.equal(unsafe.searchParams.get("reason"), "session_required");

  const unknownReason = new URL(
    buildLoginUrl({ next: "/notes", reason: "arbitrary" }),
    "https://app.example",
  );
  assert.equal(unknownReason.searchParams.get("reason"), null);
});

test("resolvePostLoginDestination mengabaikan nilai berbahaya dan default ke /notes", () => {
  assert.equal(resolvePostLoginDestination("//evil.example"), "/notes");
  assert.equal(resolvePostLoginDestination("/register"), "/notes");
  assert.equal(resolvePostLoginDestination("/notes/42"), "/notes/42");
});
