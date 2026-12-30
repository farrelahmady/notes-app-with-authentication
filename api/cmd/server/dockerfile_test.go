package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"peo.local/app/internal/migrate"
)

// TestRuntimeImageIncludesMigrations guards the container packaging regression
// where the runtime image started "migrate up" without api/migrations copied in.
func TestRuntimeImageIncludesMigrations(t *testing.T) {
	dockerfilePath := filepath.Join("..", "..", "..", "Dockerfile")
	raw, err := os.ReadFile(dockerfilePath)
	if err != nil {
		t.Fatalf("read Dockerfile: %v", err)
	}

	runtimeStage := lastStage(string(raw))
	lines := normalizedLines(runtimeStage)

	requiredPatterns := []struct {
		name    string
		pattern *regexp.Regexp
	}{
		{name: "working directory /app", pattern: regexp.MustCompile(`^WORKDIR\s+/app$`)},
		{name: "copy migrations", pattern: regexp.MustCompile(`^COPY\s+api/migrations/?\s+\./migrations/?$`)},
		{name: "migrations dir env", pattern: regexp.MustCompile(`^ENV\s+MIGRATIONS_DIR[=\s]+/app/migrations$`)},
	}
	for _, requirement := range requiredPatterns {
		if !hasMatchingLine(lines, requirement.pattern) {
			t.Fatalf("runtime stage missing %s; Dockerfile runtime stage:\n%s", requirement.name, runtimeStage)
		}
	}

	var cmdLine string
	for _, line := range lines {
		if strings.HasPrefix(line, "CMD ") {
			cmdLine = line
		}
	}
	migrateIndex := strings.Index(cmdLine, "migrate up")
	serverIndex := strings.Index(cmdLine, "/usr/local/bin/server")
	if migrateIndex < 0 || serverIndex < 0 || migrateIndex > serverIndex {
		t.Fatalf("runtime CMD must run migrate up before server, got %q", cmdLine)
	}

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := os.Stat(filepath.Join(migrationsDir, "schema_migrations.sql")); err != nil {
		t.Fatalf("migrations metadata missing from api/migrations: %v", err)
	}
	migrations, err := migrate.Load(migrationsDir)
	if err != nil {
		t.Fatalf("load api/migrations: %v", err)
	}
	if len(migrations) == 0 {
		t.Fatal("api/migrations contains no forward migrations")
	}
}

func lastStage(dockerfile string) string {
	lines := strings.Split(dockerfile, "\n")
	start := 0
	for i, line := range lines {
		if strings.HasPrefix(strings.TrimSpace(line), "FROM ") {
			start = i
		}
	}
	return strings.Join(lines[start:], "\n")
}

func normalizedLines(stage string) []string {
	var lines []string
	for _, line := range strings.Split(stage, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		lines = append(lines, trimmed)
	}
	return lines
}

func hasMatchingLine(lines []string, pattern *regexp.Regexp) bool {
	for _, line := range lines {
		if pattern.MatchString(line) {
			return true
		}
	}
	return false
}
