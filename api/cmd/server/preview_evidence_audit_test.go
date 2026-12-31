package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const (
	previewEvidenceDocPath    = "docs/evidence/preview-release-evidence.md"
	previewEvidenceScriptPath = "scripts/smoke-preview.mjs"
)

var (
	previewEvidenceStepIDRe     = regexp.MustCompile(`(?m)^    id: "([a-z0-9-]+)",$`)
	previewEvidenceStepRowRe    = regexp.MustCompile(`(?m)^\|\s*` + "`([a-z0-9-]+)`" + `\s*\|\s*([^|]*)\|\s*([^|]+)\|\s*$`)
	previewEvidenceCommitRe     = regexp.MustCompile(`\b[0-9a-f]{40}\b`)
	previewEvidenceTimestampRe  = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\b`)
	previewEvidenceGateRe       = regexp.MustCompile(`(?im)^-\s+Status gate rilis:\s+\*\*(LULUS|GAGAL)(?:\s*\([^)]*\))?\*\*\s*$`)
	previewEvidenceCredURLRe    = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^/\s:@]+:[^@\s/]+@[^\s"']+`)
	previewEvidencePrivateKeyRe = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	previewEvidenceHighRiskRe   = regexp.MustCompile(`(?i)(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})`)
	previewEvidenceSecretRe     = regexp.MustCompile(`(?im)^\s*(?:[-*]\s*)?([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[:=]\s*(\S+)`)
)

func previewEvidenceRepoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatalf("resolve repository root: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, previewEvidenceScriptPath)); err != nil {
		t.Fatalf("repository root %s does not contain %s: %v", root, previewEvidenceScriptPath, err)
	}
	return root
}

func previewEvidenceRead(t *testing.T, root, rel string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	return string(raw)
}

func previewEvidenceGate(t *testing.T, report string) string {
	t.Helper()
	matches := previewEvidenceGateRe.FindAllStringSubmatch(report, -1)
	if len(matches) != 1 {
		t.Fatalf("release evidence must contain exactly one gate status line, found %d", len(matches))
	}
	return strings.ToUpper(matches[0][1])
}

func TestPreviewEvidenceContainsRequiredReleaseMetadata(t *testing.T) {
	root := previewEvidenceRepoRoot(t)
	report := previewEvidenceRead(t, root, previewEvidenceDocPath)
	version := strings.TrimSpace(previewEvidenceRead(t, root, "VERSION"))

	required := []string{
		"commit yang diuji",
		"versi aplikasi",
		"image/tag preview",
		"url preview",
		"timestamp evidence",
	}
	lowerReport := strings.ToLower(report)
	for _, field := range required {
		if !strings.Contains(lowerReport, field) {
			t.Errorf("release evidence must include field %q", field)
		}
	}
	if !previewEvidenceCommitRe.MatchString(report) {
		t.Error("release evidence must include a full 40-character commit hash")
	}
	if version == "" || !strings.Contains(report, version) {
		t.Errorf("release evidence must include application version %q", version)
	}
	if !previewEvidenceTimestampRe.MatchString(report) {
		t.Error("release evidence must include an RFC3339 UTC timestamp")
	}

	gate := previewEvidenceGate(t, report)
	if gate == "GAGAL" {
		if !strings.Contains(lowerReport, "temuan") || !strings.Contains(lowerReport, "tindak lanjut") {
			t.Error("failed release evidence must document findings and follow-up")
		}
		if !strings.Contains(lowerReport, "tidak tersedia") {
			t.Error("failed release evidence must state unavailable preview metadata instead of inventing it")
		}
	}
}

func TestPreviewEvidenceListsEverySmokeStepWithStatus(t *testing.T) {
	root := previewEvidenceRepoRoot(t)
	script := previewEvidenceRead(t, root, previewEvidenceScriptPath)
	report := previewEvidenceRead(t, root, previewEvidenceDocPath)
	gate := previewEvidenceGate(t, report)

	stepMatches := previewEvidenceStepIDRe.FindAllStringSubmatch(script, -1)
	if len(stepMatches) == 0 {
		t.Fatal("failed to parse smoke test step ids from script")
	}

	statuses := map[string]string{}
	for _, match := range previewEvidenceStepRowRe.FindAllStringSubmatch(report, -1) {
		id := strings.ToLower(strings.TrimSpace(match[1]))
		status := strings.ToUpper(strings.TrimSpace(match[3]))
		statuses[id] = status
	}
	if len(statuses) == 0 {
		t.Fatal("failed to parse smoke test step statuses from release evidence")
	}

	allowedStatuses := map[string]bool{
		"PASS":                           true,
		"FAIL":                           true,
		"SKIP":                           true,
		"TIDAK DIJALANKAN (BLOCKED)":     true,
		"TIDAK DIJALANKAN":               true,
		"TIDAK LULUS (TIDAK DIJALANKAN)": true,
	}
	allPass := true
	for _, match := range stepMatches {
		id := match[1]
		status, exists := statuses[id]
		if !exists {
			t.Errorf("release evidence is missing smoke test step %q", id)
			allPass = false
			continue
		}
		if !allowedStatuses[status] {
			t.Errorf("release evidence step %q has unrecognized status %q", id, status)
		}
		if !strings.HasPrefix(status, "PASS") {
			allPass = false
		}
	}
	if gate == "LULUS" && !allPass {
		t.Error("release gate cannot be LULUS unless every smoke test step is PASS")
	}
}

func TestPreviewEvidenceContainsNoSecrets(t *testing.T) {
	root := previewEvidenceRepoRoot(t)
	report := previewEvidenceRead(t, root, previewEvidenceDocPath)

	checks := []struct {
		name string
		re   *regexp.Regexp
	}{
		{name: "credential URL", re: previewEvidenceCredURLRe},
		{name: "private key", re: previewEvidencePrivateKeyRe},
		{name: "high-risk token/JWT", re: previewEvidenceHighRiskRe},
		{name: "secret assignment", re: previewEvidenceSecretRe},
	}
	for _, check := range checks {
		if matches := check.re.FindAllString(report, -1); len(matches) > 0 {
			t.Errorf("release evidence must not contain %s pattern (%d match(es))", check.name, len(matches))
		}
	}
}

func TestPreviewEvidenceDocumentsSandboxDockerBoundary(t *testing.T) {
	root := previewEvidenceRepoRoot(t)
	report := strings.ToLower(previewEvidenceRead(t, root, previewEvidenceDocPath))
	required := []string{"docker", "sandbox", "preview", "tidak dijalankan"}
	for _, phrase := range required {
		if !strings.Contains(report, phrase) {
			t.Errorf("release evidence must document preview/sandbox Docker boundary; missing %q", phrase)
		}
	}
}
