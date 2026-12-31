package tests

import (
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// staticAuditRepoRoot resolves the repository root from api/tests without
// relying on the current working directory or any network/Docker access.
func staticAuditRepoRoot(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("audit statis: tidak dapat menentukan path file test")
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(thisFile), "..", ".."))
	if _, err := os.Stat(filepath.Join(root, "Makefile")); err != nil {
		t.Fatalf("audit statis: root repositori tidak ditemukan di %s: %v", root, err)
	}
	return root
}

func readStaticAuditFile(t *testing.T, root, relativePath string) string {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(relativePath))
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("audit statis: gagal membaca %s: %v", relativePath, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		t.Fatalf("audit statis: %s kosong", relativePath)
	}
	return string(data)
}

func assertStaticAuditContainsAll(t *testing.T, source, label string, required []string) {
	t.Helper()
	for _, token := range required {
		if !strings.Contains(source, token) {
			t.Errorf("%s: token wajib tidak ditemukan: %q", label, token)
		}
	}
}

func TestStaticAuditStoryArtifactsComplete(t *testing.T) {
	root := staticAuditRepoRoot(t)
	tasks := map[string][]string{
		"T1-STATIC-AUDIT": {
			"docs/dockerfile-preview-static-audit.md",
		},
		"T2-SMOKE-SCRIPT": {
			"docs/smoke/preview-smoke.mjs",
			"docs/smoke/README.md",
		},
		"T3-EVIDENCE-RUNBOOK": {
			"docs/release/preview-release-evidence.md",
			"docs/release/preview-release-runbook.md",
		},
		"T4-STATIC-TEST-GATE": {
			"api/tests/static_audit_test.go",
			"docs/release/sandbox-verification-gate.md",
		},
	}

	taskNames := make([]string, 0, len(tasks))
	for task := range tasks {
		taskNames = append(taskNames, task)
	}
	sort.Strings(taskNames)

	for _, task := range taskNames {
		for _, relativePath := range tasks[task] {
			path := filepath.Join(root, filepath.FromSlash(relativePath))
			info, err := os.Stat(path)
			if err != nil {
				t.Errorf("%s: artefak %s tidak tersedia: %v", task, relativePath, err)
				continue
			}
			if info.IsDir() {
				t.Errorf("%s: artefak %s harus berupa file", task, relativePath)
				continue
			}
			if info.Size() == 0 {
				t.Errorf("%s: artefak %s kosong", task, relativePath)
				continue
			}
			readStaticAuditFile(t, root, relativePath)
		}
	}
}

func TestStaticAuditSmokeScriptCoversRequiredFlows(t *testing.T) {
	root := staticAuditRepoRoot(t)
	script := readStaticAuditFile(t, root, "docs/smoke/preview-smoke.mjs")
	readme := readStaticAuditFile(t, root, "docs/smoke/README.md")

	assertStaticAuditContainsAll(t, script, "docs/smoke/preview-smoke.mjs", []string{
		// Entry point and step registration for all required smoke steps.
		"const steps = [",
		"\"AC-03 Kesehatan preview GET /api/v1/health\"",
		"\"AC-04 Registrasi, login, envelope, cookie, dan /auth/me\"",
		"\"AC-05 Create, list, detail, update, delete, dan 404 setelah delete\"",
		"\"AC-06 Pencarian kata kunci positif dan negatif dalam sesi yang sama\"",
		"\"AC-08 Isolasi IDOR dua pengguna A dan B\"",
		"\"AC-07 Logout, cookie dihapus, dan replay sesi ditolak 401\"",
		// Registration, login, session check, and logout endpoints.
		"async function registerAndLogin(",
		"`${API_PREFIX}/auth/register`",
		"`${API_PREFIX}/auth/login`",
		"`${API_PREFIX}/auth/me`",
		"async function stepLogout(",
		"`${API_PREFIX}/auth/logout`",
		"UNAUTHENTICATED",
		// CRUD and search endpoints.
		"async function stepNotesCrud(",
		"async function stepSearch(",
		"`${API_PREFIX}/notes`",
		"`${API_PREFIX}/notes/${encodeURIComponent(note.id)}`",
		"?q=${encodeURIComponent(marker)}",
		"?q=${encodeURIComponent(negativeMarker)}",
		"NOT_FOUND",
		// Two-user IDOR isolation across detail, update, and delete attacks.
		"async function stepIdorTwoUsers(",
		"ctx.users.A = await registerAndLogin(ctx, \"A\")",
		"ctx.users.B = await registerAndLogin(ctx, \"B\")",
		"{ method: \"GET\", body: undefined, label: \"GET detail\" }",
		"{ method: \"PUT\", body: attackBody, label: \"PUT update\" }",
		"{ method: \"PATCH\", body: attackBody, label: \"PATCH update\" }",
		"{ method: \"DELETE\", body: undefined, label: \"DELETE\" }",
		// Preview target is explicitly external config, never a hardcoded host.
		"process.env.PREVIEW_BASE_URL",
	})

	assertStaticAuditContainsAll(t, readme, "docs/smoke/README.md", []string{
		"| AC-03 |",
		"| AC-04 |",
		"| AC-05 |",
		"| AC-06 |",
		"| AC-08 |",
		"| AC-07 |",
		"Registrasi",
		"Create, list, detail, update, delete",
		"Pencarian",
		"Logout",
		"Isolasi IDOR dua pengguna A dan B",
		"bukan dari\nsandbox Task",
	})

	// The smoke script must not shell out or invoke Docker/Compose itself; it
	// only performs HTTP requests to the explicitly configured preview origin.
	forbiddenScriptPatterns := map[string]*regexp.Regexp{
		"child process":  regexp.MustCompile(`\bchild_process\b|execSync\(|\bspawn\(`),
		"docker command": regexp.MustCompile(`(?i)\bdocker(?:\s+compose|\s+build|\s+run)\b`),
	}
	for label, pattern := range forbiddenScriptPatterns {
		if match := pattern.FindString(script); match != "" {
			t.Errorf("docs/smoke/preview-smoke.mjs: ditemukan %s terlarang: %q", label, match)
		}
	}
}

func TestStaticAuditStoryArtifactsHaveNoSecrets(t *testing.T) {
	root := staticAuditRepoRoot(t)

	var files []string
	walkRoots := []string{
		filepath.Join(root, "docs", "smoke"),
		filepath.Join(root, "docs", "release"),
	}
	for _, walkRoot := range walkRoots {
		err := filepath.WalkDir(walkRoot, func(path string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if entry.IsDir() {
				return nil
			}
			relative, relErr := filepath.Rel(root, path)
			if relErr != nil {
				return relErr
			}
			files = append(files, filepath.ToSlash(relative))
			return nil
		})
		if err != nil {
			t.Fatalf("audit statis: gagal memindai direktori %s: %v", walkRoot, err)
		}
	}
	files = append(files, "docs/dockerfile-preview-static-audit.md")
	sort.Strings(files)

	secretPatterns := map[string]*regexp.Regexp{
		"private key block":   regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`),
		"credential URI":      regexp.MustCompile(`(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://[^\s/:@]+:[^\s/@]+@`),
		"bearer token":        regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/-]{16,}`),
		"AWS access key":      regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
		"GitHub token":        regexp.MustCompile(`\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b`),
		"Slack token":         regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
		"JWT token":           regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`),
		"cookie header value": regexp.MustCompile(`(?im)^\s*(?:set-)?cookie\s*:\s*[A-Za-z0-9_.-]+=`),
		"inline secret value": regexp.MustCompile(`(?im)^\s*(?:DATABASE_URL|SESSION_SECRET|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD)\s*=\s*[^\s#]+`),
	}

	for _, relativePath := range files {
		content := readStaticAuditFile(t, root, relativePath)
		for label, pattern := range secretPatterns {
			if match := pattern.FindString(content); match != "" {
				t.Errorf("audit statis secret scan: %s memuat indikasi %s", relativePath, label)
			}
		}
	}
}

func TestStaticAuditEvidenceTemplateNeverClaimsPass(t *testing.T) {
	root := staticAuditRepoRoot(t)
	evidence := readStaticAuditFile(t, root, "docs/release/preview-release-evidence.md")

	if regexp.MustCompile(`(?i)\bpass(?:ed)?\b`).MatchString(evidence) {
		t.Error("template evidence default tidak boleh memuat klaim PASS")
	}
	if regexp.MustCompile(`\bLULUS\b`).MatchString(evidence) {
		t.Error("template evidence default tidak boleh memuat klaim LULUS")
	}
	assertStaticAuditContainsAll(t, evidence, "docs/release/preview-release-evidence.md", []string{
		"| Status gate rilis preview | **BLOCKED** |",
		"| Keputusan gate rilis preview | **BLOCKED** |",
		"di luar sandbox",
		"Status default",
	})

	lines := strings.Split(evidence, "\n")
	statusRows := 0
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "| ") {
			continue
		}
		cells := strings.Split(trimmed, "|")
		if len(cells) < 3 {
			continue
		}
		first := strings.TrimSpace(cells[1])
		if strings.HasPrefix(first, "AC-0") {
			statusRows++
			if !strings.Contains(trimmed, "| UNRUN |") {
				t.Errorf("evidence default: baris %s harus berstatus UNRUN: %s", first, trimmed)
			}
		}
		if strings.HasPrefix(first, "PREP-") {
			statusRows++
			if !strings.Contains(trimmed, "| BLOCKED |") {
				t.Errorf("evidence default: baris %s harus berstatus BLOCKED: %s", first, trimmed)
			}
		}
	}
	if statusRows != 9 {
		t.Errorf("evidence default: jumlah baris status PREP/AC diharapkan 9, ditemukan %d", statusRows)
	}
}

func TestStaticAuditSandboxBoundaryAndGateReport(t *testing.T) {
	root := staticAuditRepoRoot(t)
	runbook := readStaticAuditFile(t, root, "docs/release/preview-release-runbook.md")
	readme := readStaticAuditFile(t, root, "docs/smoke/README.md")
	gateReport := readStaticAuditFile(t, root, "docs/release/sandbox-verification-gate.md")

	assertStaticAuditContainsAll(t, runbook, "docs/release/preview-release-runbook.md", []string{
		"Sandbox Task tidak memiliki Docker daemon maupun akses URL preview",
		"di luar sandbox",
		"G6/G7",
		"Status `PASS` hanya boleh diisi setelah langkah dieksekusi nyata di G6/G7",
		"Jangan mengisi `PASS` dari asumsi, review statis, atau",
	})
	assertStaticAuditContainsAll(t, readme, "docs/smoke/README.md", []string{
		"bukan dari\nsandbox Task",
		"tidak membutuhkan dependency, Docker, browser, Playwright, atau display",
	})
	assertStaticAuditContainsAll(t, gateReport, "docs/release/sandbox-verification-gate.md", []string{
		"Status smoke test preview: **BLOCKED**",
		"make lint",
		"make test",
		"make build",
		"make check",
		"make migrate",
		"T1-STATIC-AUDIT",
		"T2-SMOKE-SCRIPT",
		"T3-EVIDENCE-RUNBOOK",
		"T4-STATIC-TEST-GATE",
		"tanpa Docker",
		"tanpa akses URL preview",
		"Protected path",
		"execution report",
	})

	// The sandbox gate report must not contain executable Docker or preview
	// commands; it only records sandbox verification results.
	forbiddenGateCommands := map[string]*regexp.Regexp{
		"docker command":         regexp.MustCompile(`(?im)^\s*(?:\$\s*)?docker(?:\s+compose|\s+build|\s+run)\b`),
		"preview curl command":   regexp.MustCompile(`(?im)^\s*(?:\$\s*)?curl\s+.*(?:preview|localhost|127\.0\.0\.1)`),
		"preview base URL value": regexp.MustCompile(`(?m)^\s*PREVIEW_BASE_URL\s*=\s*["']?https?://`),
		"pass claim":             regexp.MustCompile(`(?i)\bpass(?:ed)?\b`),
	}
	for label, pattern := range forbiddenGateCommands {
		if match := pattern.FindString(gateReport); match != "" {
			t.Errorf("docs/release/sandbox-verification-gate.md: tidak boleh memuat %s: %q", label, match)
		}
	}

	// Static audit tests must stay offline: verify this file does not import
	// network, process execution, or HTTP test server packages.
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("audit statis: tidak dapat menentukan path file test")
	}
	source, err := os.ReadFile(thisFile)
	if err != nil {
		t.Fatalf("audit statis: gagal membaca source test sendiri: %v", err)
	}
	parsed, err := parser.ParseFile(token.NewFileSet(), thisFile, source, parser.ImportsOnly)
	if err != nil {
		t.Fatalf("audit statis: gagal mem-parse import test sendiri: %v", err)
	}
	forbiddenImports := map[string]bool{
		"net":           true,
		"net/" + "http": true,
		"os/" + "exec":  true,
	}
	for _, spec := range parsed.Imports {
		importPath, unquoteErr := strconv.Unquote(spec.Path.Value)
		if unquoteErr != nil {
			t.Errorf("audit statis: import tidak valid %s: %v", spec.Path.Value, unquoteErr)
			continue
		}
		if forbiddenImports[importPath] {
			t.Errorf("audit statis: test tidak boleh mengimpor %s", importPath)
		}
	}
}
