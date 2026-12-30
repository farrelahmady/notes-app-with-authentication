import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

let registered = false;

const STUBS = new Map(
  Object.entries({
    "next/navigation": pathToFileURL(
      new URL("./stubs/next-navigation.mjs", import.meta.url).pathname,
    ).href,
    "next/headers": pathToFileURL(
      new URL("./stubs/next-headers.mjs", import.meta.url).pathname,
    ).href,
    "next/cache": pathToFileURL(
      new URL("./stubs/next-cache.mjs", import.meta.url).pathname,
    ).href,
    "next/link": pathToFileURL(
      new URL("./stubs/next-link.mjs", import.meta.url).pathname,
    ).href,
  }),
);

/**
 * Loader test minimal agar file .ts/.tsx komponen bisa diimpor oleh node:test
 * tanpa menambah dependency test baru. Modul Next.js yang dipakai komponen
 * diarahkan ke stub deterministik di tests/helpers/stubs.
 */
export function registerTsxLoader() {
  if (registered) {
    return;
  }
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const stub = STUBS.get(specifier);
      if (stub) {
        return { url: stub, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (
        url.startsWith("file:") &&
        /\.tsx?$/.test(url) &&
        !url.endsWith(".d.ts")
      ) {
        const filename = fileURLToPath(url);
        const source = readFileSync(filename, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filename,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            esModuleInterop: true,
            sourceMap: false,
          },
        });
        return {
          format: "module",
          source: transpiled.outputText,
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
}
