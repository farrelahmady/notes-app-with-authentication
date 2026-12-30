import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { access } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SessionClient } from "./session-client.mjs";

const require = createRequire(import.meta.url);
const { Client: PgClient } = require("pg");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const API_DIR = path.join(REPO_ROOT, "api");
const WEB_DIR = path.join(REPO_ROOT, "web");
const NEXT_BIN = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");

const READY_TIMEOUT_MS = 180_000;
const MIGRATE_TIMEOUT_MS = 180_000;
const STOP_GRACE_MS = 5_000;
const MAX_LOG_CHARS = 40_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendBounded(current, chunk) {
  const next = current + String(chunk);
  if (next.length <= MAX_LOG_CHARS) {
    return next;
  }
  return `${next.slice(0, MAX_LOG_CHARS)}\n...<log dipotong>`;
}

function redactDiagnostics(text, databaseUrl = "") {
  let output = String(text ?? "");
  if (databaseUrl) {
    output = output.split(databaseUrl).join("<DATABASE_URL>");
  }
  output = output.replace(
    /postgres(?:ql)?:\/\/([^:@\s/]+):([^@\s/]+)@/gi,
    "postgresql://$1:<redacted>@",
  );
  output = output.replace(/session=[^;\s]+/gi, "session=<redacted>");
  output = output.replace(/(password\s*[=:]\s*)[^\s,;]+/gi, "$1<redacted>");
  return output;
}

function createRunId() {
  return `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("tidak dapat menentukan port bebas"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });
}

function signalProcessTree(managed, signal) {
  if (!managed.child.pid) {
    return;
  }
  try {
    process.kill(-managed.child.pid, signal);
  } catch {
    try {
      managed.child.kill(signal);
    } catch {
      // Proses sudah berhenti.
    }
  }
}

function spawnManagedProcess(name, command, args, { cwd, env, databaseUrl }) {
  let stdout = "";
  let stderr = "";
  let exited = null;
  let spawnError = null;

  const child = spawn(command, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout?.on("data", (chunk) => {
    stdout = appendBounded(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendBounded(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      exited = { code, signal };
      resolve(exited);
    });
  });

  const managed = {
    name,
    child,
    stop: async () => {
      if (spawnError || exited) {
        return;
      }
      signalProcessTree(managed, "SIGTERM");
      await Promise.race([exitPromise, delay(STOP_GRACE_MS)]);
      if (!exited) {
        signalProcessTree(managed, "SIGKILL");
        await Promise.race([exitPromise, delay(2_000)]);
      }
    },
    diagnostics: () =>
      redactDiagnostics(
        [
          `${name} exit=${exited ? JSON.stringify(exited) : "running"}`,
          spawnError ? `spawn error=${spawnError.message}` : "",
          stdout ? `stdout:\n${stdout}` : "",
          stderr ? `stderr:\n${stderr}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        databaseUrl,
      ),
    isGone: () => exited !== null || spawnError !== null,
    spawnErrorMessage: () => (spawnError ? spawnError.message : null),
  };
  return managed;
}

async function runToCompletion(
  command,
  args,
  { cwd, env, timeoutMs, databaseUrl },
) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finish = (error, result) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    };

    child.stdout?.on("data", (chunk) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.once("error", (error) => {
      finish(
        new Error(
          `${command} ${args.join(" ")} gagal dijalankan: ${redactDiagnostics(error.message, databaseUrl)}`,
        ),
      );
    });
    child.once("close", (code, signal) => {
      if (code === 0) {
        finish(null, { stdout, stderr });
        return;
      }
      const details = redactDiagnostics(
        `code=${code} signal=${signal ?? "none"}\n${stdout}\n${stderr}`,
        databaseUrl,
      );
      finish(
        new Error(`${command} ${args.join(" ")} gagal (${details.trim()})`),
      );
    });

    const timer = setTimeout(() => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // abaikan
          }
        }
      }
      finish(
        new Error(
          `${command} ${args.join(" ")} melebihi batas waktu ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
  });
}

async function fetchWithTimeout(url, timeoutMs = 3_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function waitForReady(managed, url, check, { timeoutMs, databaseUrl }) {
  const deadline = Date.now() + timeoutMs;
  let lastFailure = "belum ada respons";
  while (Date.now() < deadline) {
    if (managed.spawnErrorMessage()) {
      throw new Error(
        `${managed.name} gagal dimulai: ${managed.spawnErrorMessage()}\n${managed.diagnostics()}`,
      );
    }
    if (managed.isGone()) {
      throw new Error(
        `${managed.name} berhenti sebelum siap:\n${managed.diagnostics()}`,
      );
    }
    try {
      const response = await fetchWithTimeout(url);
      if (await check(response)) {
        return;
      }
      lastFailure = `status=${response.status}`;
    } catch (error) {
      lastFailure = redactDiagnostics(error?.message ?? String(error), databaseUrl);
    }
    await delay(200);
  }
  throw new Error(
    `${managed.name} tidak siap dalam ${timeoutMs}ms (${lastFailure}):\n${managed.diagnostics()}`,
  );
}

async function verifySchema(db) {
  const tableRows = await db.query(`
    SELECT
      to_regclass('public.users') AS users,
      to_regclass('public.sessions') AS sessions,
      to_regclass('public.notes') AS notes
  `);
  const tables = tableRows.rows[0] ?? {};
  for (const name of ["users", "sessions", "notes"]) {
    if (!tables[name]) {
      throw new Error(
        `skema PostgreSQL belum diterapkan: tabel ${name} tidak ditemukan`,
      );
    }
  }

  const requiredColumns = {
    users: ["id", "email", "password_hash"],
    sessions: ["id", "user_id", "token_hash", "expires_at", "revoked_at"],
    notes: ["id", "user_id", "title", "content", "created_at", "updated_at"],
  };
  for (const [table, columns] of Object.entries(requiredColumns)) {
    const result = await db.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1
         AND column_name = ANY($2::text[])`,
      [table, columns],
    );
    const found = new Set(result.rows.map((row) => row.column_name));
    const missing = columns.filter((column) => !found.has(column));
    if (missing.length > 0) {
      throw new Error(
        `skema PostgreSQL belum lengkap: kolom ${table}.${missing.join(`, ${table}.`)} tidak ditemukan`,
      );
    }
  }
}

async function readCounts(db) {
  const result = await db.query(`
    SELECT
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM sessions) AS sessions,
      (SELECT count(*)::int FROM notes) AS notes
  `);
  const row = result.rows[0] ?? {};
  return {
    users: Number(row.users ?? 0),
    sessions: Number(row.sessions ?? 0),
    notes: Number(row.notes ?? 0),
  };
}

function expectStatus(response, expected, context) {
  if (response.status !== expected) {
    throw new Error(
      `${context}: status=${response.status}, diharapkan ${expected}; body=${String(response.body).slice(0, 500)}`,
    );
  }
}

function parseEnvelope(response, context) {
  if (!response.json || typeof response.json !== "object") {
    throw new Error(
      `${context}: respons bukan JSON valid; body=${String(response.body).slice(0, 500)}`,
    );
  }
  return response.json;
}

async function cleanupDatabase(db, state) {
  const emails = Array.from(
    new Set(
      Array.from(state.userEmails)
        .filter((email) => typeof email === "string" && email.length > 0)
        .map((email) => email.trim().toLowerCase()),
    ),
  );
  const trackedIds = Array.from(state.userIds);
  const prefixPattern = `${state.prefix}-%`;

  await db.query("BEGIN");
  let testIds = [];
  let removed;
  try {
    const userRows = await db.query(
      `SELECT id FROM users
       WHERE lower(email) = ANY($1::text[])
          OR id = ANY($2::bigint[])
          OR lower(email) LIKE $3`,
      [emails, trackedIds, prefixPattern],
    );
    testIds = userRows.rows.map((row) => String(row.id));

    let notesDeleted = 0;
    let sessionsDeleted = 0;
    let usersDeleted = 0;
    if (testIds.length > 0) {
      const notesResult = await db.query(
        `DELETE FROM notes WHERE user_id = ANY($1::bigint[])`,
        [testIds],
      );
      notesDeleted = notesResult.rowCount ?? 0;
      const sessionsResult = await db.query(
        `DELETE FROM sessions WHERE user_id = ANY($1::bigint[])`,
        [testIds],
      );
      sessionsDeleted = sessionsResult.rowCount ?? 0;
      const usersResult = await db.query(
        `DELETE FROM users WHERE id = ANY($1::bigint[])`,
        [testIds],
      );
      usersDeleted = usersResult.rowCount ?? 0;
    }
    await db.query("COMMIT");
    removed = {
      notes: notesDeleted,
      sessions: sessionsDeleted,
      users: usersDeleted,
      userIds: testIds,
    };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw new Error(`cleanup data test gagal: ${error.message}`);
  }

  const remainingResult = await db.query(
    `SELECT
       (SELECT count(*)::int FROM users
        WHERE lower(email) = ANY($1::text[])
           OR id = ANY($2::bigint[])
           OR lower(email) LIKE $3) AS users,
       (SELECT count(*)::int FROM notes WHERE user_id = ANY($4::bigint[])) AS notes,
       (SELECT count(*)::int FROM sessions WHERE user_id = ANY($4::bigint[])) AS sessions`,
    [emails, trackedIds, prefixPattern, testIds],
  );
  const remainingRow = remainingResult.rows[0] ?? {};
  const remaining = {
    users: Number(remainingRow.users ?? 0),
    notes: Number(remainingRow.notes ?? 0),
    sessions: Number(remainingRow.sessions ?? 0),
  };
  if (remaining.users !== 0 || remaining.notes !== 0 || remaining.sessions !== 0) {
    throw new Error(
      `cleanup data test menyisakan baris: users=${remaining.users} sessions=${remaining.sessions} notes=${remaining.notes}`,
    );
  }

  const after = await readCounts(db);
  if (state.baseline) {
    if (
      after.users !== state.baseline.users ||
      after.sessions !== state.baseline.sessions ||
      after.notes !== state.baseline.notes
    ) {
      throw new Error(
        `cleanup mengubah jumlah data non-test: before=${JSON.stringify(state.baseline)} after=${JSON.stringify(after)}`,
      );
    }
  }

  return {
    removed,
    remaining,
    baseline: state.baseline,
    after,
  };
}

/**
 * Starts the full cross-layer E2E harness:
 * - runs PostgreSQL migrations from api/cmd/migrate,
 * - starts the real Go API and real Next.js app on random loopback ports,
 * - waits for health/ready endpoints,
 * - registers and logs in unique e2e-<run-id> users A and B with isolated
 *   SessionClient cookie jars,
 * - seeds one unique note per user through the existing notes endpoint,
 * - exposes cleanup() to delete notes/sessions/users for the test users only
 *   and verify the baseline database counts are restored.
 */
export async function startE2eHarness() {
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (databaseUrl.length === 0) {
    throw new Error(
      "DATABASE_URL wajib diisi untuk E2E PostgreSQL nyata (tanpa Docker)",
    );
  }

  const runId = createRunId();
  const prefix = `e2e-${runId}`;
  const emailA = `${prefix}-a@example.com`;
  const emailB = `${prefix}-b@example.com`;
  const passwordA = `E2ePassA-${runId}!`;
  const passwordB = `E2ePassB-${runId}!`;

  const state = {
    prefix,
    db: null,
    baseline: null,
    userIds: new Set(),
    userEmails: new Set([emailA, emailB]),
    processes: [],
    cleanupPromise: null,
  };

  let apiProc = null;
  let webProc = null;
  let apiBaseUrl = "";
  let webBaseUrl = "";
  let anonymous = null;
  let userA = null;
  let userB = null;

  const harness = {
    runId,
    prefix,
    apiBaseUrl: "",
    webBaseUrl: "",
    userA: null,
    userB: null,
    anonymous: null,
    get db() {
      return state.db;
    },
    query(sql, params) {
      if (!state.db) {
        throw new Error("koneksi PostgreSQL harness belum tersedia");
      }
      return state.db.query(sql, params);
    },
    cleanup() {
      if (!state.cleanupPromise) {
        state.cleanupPromise = (async () => {
          let failure = null;
          let result = null;
          if (state.db) {
            try {
              result = await cleanupDatabase(state.db, state);
            } catch (error) {
              failure = error;
            }
          }
          for (const managed of state.processes.splice(0).reverse()) {
            try {
              await managed.stop();
            } catch (error) {
              failure ??= error;
            }
          }
          if (state.db) {
            try {
              await state.db.end();
            } catch (error) {
              failure ??= error;
            }
          }
          if (failure) {
            throw failure;
          }
          return result;
        })();
      }
      return state.cleanupPromise;
    },
  };

  try {
    await runToCompletion("go", ["run", "./cmd/migrate", "up"], {
      cwd: API_DIR,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      timeoutMs: MIGRATE_TIMEOUT_MS,
      databaseUrl,
    });

    const db = new PgClient({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 10_000,
    });
    await db.connect();
    state.db = db;
    await verifySchema(db);
    state.baseline = await readCounts(db);

    const apiPort = await getFreePort();
    let webPort = await getFreePort();
    while (webPort === apiPort) {
      webPort = await getFreePort();
    }
    apiBaseUrl = `http://127.0.0.1:${apiPort}`;
    webBaseUrl = `http://127.0.0.1:${webPort}`;
    harness.apiBaseUrl = apiBaseUrl;
    harness.webBaseUrl = webBaseUrl;

    apiProc = spawnManagedProcess("API", "go", ["run", "./cmd/server"], {
      cwd: API_DIR,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        API_PORT: String(apiPort),
        SESSION_TTL: "1h",
        COOKIE_SECURE: "false",
      },
      databaseUrl,
    });
    state.processes.push(apiProc);
    await waitForReady(
      apiProc,
      `${apiBaseUrl}/api/v1/health`,
      async (response) => {
        if (response.status !== 200) {
          return false;
        }
        const payload = await response.json().catch(() => null);
        return payload?.data?.status === "ok";
      },
      { timeoutMs: READY_TIMEOUT_MS, databaseUrl },
    );

    try {
      await access(NEXT_BIN);
    } catch {
      throw new Error(
        `Next.js belum terpasang (${path.relative(REPO_ROOT, NEXT_BIN)}); jalankan pnpm --dir web install --frozen-lockfile`,
      );
    }
    webProc = spawnManagedProcess(
      "Web",
      process.execPath,
      [
        NEXT_BIN,
        "dev",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(webPort),
      ],
      {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          API_INTERNAL_URL: apiBaseUrl,
          NEXT_TELEMETRY_DISABLED: "1",
          NODE_ENV: "development",
        },
        databaseUrl,
      },
    );
    state.processes.push(webProc);
    await waitForReady(
      webProc,
      `${webBaseUrl}/login`,
      async (response) => {
        if (response.status !== 200) {
          return false;
        }
        const html = await response.text();
        return html.includes("Masuk");
      },
      { timeoutMs: READY_TIMEOUT_MS, databaseUrl },
    );

    anonymous = new SessionClient({
      webBaseUrl,
      apiBaseUrl,
      label: "anonymous",
    });
    harness.anonymous = anonymous;

    const registerAndLogin = async (label, email, password) => {
      const client = new SessionClient({
        webBaseUrl,
        apiBaseUrl,
        label,
      });
      const registerResponse = await client.register(email, password);
      expectStatus(registerResponse, 201, `${label} register`);
      const registerEnvelope = parseEnvelope(registerResponse, `${label} register`);
      const registered = registerEnvelope.data;
      if (
        !registered ||
        typeof registered.id !== "string" ||
        registered.id.length === 0 ||
        typeof registered.email !== "string"
      ) {
        throw new Error(`${label} register: payload data tidak valid`);
      }
      if (registered.email !== email.toLowerCase()) {
        throw new Error(`${label} register: email hasil registrasi tidak cocok`);
      }
      if (client.hasSessionCookie()) {
        throw new Error(`${label} register: registrasi tidak boleh membuat cookie sesi`);
      }
      state.userIds.add(registered.id);
      state.userEmails.add(registered.email);

      const loginResponse = await client.login(email, password);
      expectStatus(loginResponse, 200, `${label} login`);
      const loginEnvelope = parseEnvelope(loginResponse, `${label} login`);
      const loggedIn = loginEnvelope.data;
      if (!loggedIn || loggedIn.id !== registered.id || typeof loggedIn.email !== "string") {
        throw new Error(`${label} login: payload data tidak valid`);
      }
      if (!client.hasSessionCookie()) {
        throw new Error(`${label} login: cookie sesi tidak tersimpan di cookie jar`);
      }

      const meResponse = await client.me();
      expectStatus(meResponse, 200, `${label} auth/me`);
      const meEnvelope = parseEnvelope(meResponse, `${label} auth/me`);
      if (meEnvelope.data?.id !== registered.id) {
        throw new Error(`${label} auth/me: identitas sesi tidak cocok`);
      }

      const directMe = await client.requestApi("/api/v1/auth/me", { method: "GET" });
      expectStatus(directMe, 200, `${label} direct auth/me`);
      const directMeEnvelope = parseEnvelope(directMe, `${label} direct auth/me`);
      if (directMeEnvelope.data?.id !== registered.id) {
        throw new Error(`${label} direct auth/me: identitas sesi tidak cocok`);
      }

      return {
        id: registered.id,
        email: registered.email,
        password,
        client,
        note: null,
      };
    };

    const seedNote = async (user, label) => {
      const marker = `${runId}-${label.toLowerCase()}-only`;
      const title = `[${runId}] ${label} seeded note ${marker}`;
      const content = `[${runId}] ${label} seeded content ${label.toLowerCase()}-private`;
      const response = await user.client.createNote({ title, content });
      expectStatus(response, 201, `seed note ${label}`);
      const envelope = parseEnvelope(response, `seed note ${label}`);
      const note = envelope.data;
      if (
        !note ||
        typeof note.id !== "string" ||
        note.user_id !== user.id ||
        note.title !== title ||
        note.content !== content
      ) {
        throw new Error(`seed note ${label}: payload catatan tidak sesuai`);
      }
      const stored = await state.db.query(
        `SELECT id::text AS id, user_id::text AS user_id, title, content
         FROM notes WHERE id = $1`,
        [note.id],
      );
      if (stored.rowCount !== 1 || stored.rows[0].user_id !== user.id) {
        throw new Error(`seed note ${label}: baris catatan tidak ditemukan di PostgreSQL`);
      }
      return {
        id: note.id,
        userId: note.user_id,
        title: note.title,
        content: note.content,
        createdAt: note.created_at,
        updatedAt: note.updated_at,
        marker,
      };
    };

    userA = await registerAndLogin("user-a", emailA, passwordA);
    userB = await registerAndLogin("user-b", emailB, passwordB);
    userA.note = await seedNote(userA, "A");
    userB.note = await seedNote(userB, "B");
    harness.userA = userA;
    harness.userB = userB;
    return harness;
  } catch (error) {
    await harness.cleanup().catch(() => {});
    throw error;
  }
}

export const e2eInternals = {
  REPO_ROOT,
  API_DIR,
  WEB_DIR,
  redactDiagnostics,
};
