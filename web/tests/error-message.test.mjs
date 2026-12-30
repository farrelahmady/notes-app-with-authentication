import test from "node:test";
import assert from "node:assert/strict";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ErrorMessage } = await import("../components/ErrorMessage.tsx");
const { FormError } = await import("../components/auth/FormError.tsx");
const { FormField } = await import("../components/auth/FormField.tsx");

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

test("ErrorMessage merender role alert/aria-live, escaping HTML, dan wrapping responsif", () => {
  assert.equal(render(ErrorMessage, {}), "");
  assert.equal(render(ErrorMessage, { message: null }), "");
  assert.equal(render(ErrorMessage, { message: "" }), "");

  const markup = render(ErrorMessage, {
    id: "pesan-error",
    message: "<script>alert(1)</script>",
  });
  assert.match(markup, /id="pesan-error"/);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /aria-live="assertive"/);
  assert.match(markup, /aria-atomic="true"/);
  assert.match(markup, /min-w-0/);
  assert.match(markup, /break-words/);
  assert.ok(!markup.includes("<script>"));
  assert.ok(markup.includes("&lt;script&gt;"));
});

test("ErrorMessage mendukung fieldErrors dengan label dan daftar yang membungkus", () => {
  const markup = render(ErrorMessage, {
    message: "Periksa kembali isian formulir.",
    fieldErrors: {
      email: "Format email tidak valid.",
      password: "Kata sandi minimal 8 karakter.",
    },
    fieldLabels: { email: "Email", password: "Kata sandi" },
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Periksa kembali isian formulir\./);
  assert.match(markup, /<ul/);
  assert.match(markup, /Email: /);
  assert.match(markup, /Format email tidak valid\./);
  assert.match(markup, /Kata sandi minimal 8 karakter\./);
  assert.match(markup, /break-words/);

  const fieldOnly = render(ErrorMessage, {
    fieldErrors: { title: "Judul wajib diisi." },
  });
  assert.match(fieldOnly, /role="alert"/);
  assert.match(fieldOnly, /Judul wajib diisi\./);
});

test("FormError dan FormField memakai ErrorMessage serta menandai input invalid", () => {
  const formError = render(FormError, {
    id: "form-error",
    message: "Data belum valid.",
  });
  assert.match(formError, /role="alert"/);
  assert.match(formError, /aria-live="assertive"/);

  const field = render(FormField, {
    id: "field-email",
    name: "email",
    label: "Email",
    type: "email",
    value: "salah",
    onChange: () => {},
    error: "Format email tidak valid.",
  });
  assert.match(field, /aria-invalid="true"/);
  assert.match(field, /aria-describedby="field-email-error"/);
  assert.match(field, /id="field-email-error"/);
  assert.match(field, /role="alert"/);
  assert.match(field, /Format email tidak valid\./);
});
