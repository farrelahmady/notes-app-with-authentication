package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

const (
	previewAuditReportPath    = "docs/technical-design/static-audit-dockerfile-dan-konfigurasi-preview.md"
	previewComposePath        = "docker-compose.preview.yml"
	previewEnvExamplePath     = ".env.example"
	previewRootDockerfilePath = "Dockerfile"
	previewWebDockerfilePath  = "web/Dockerfile"
)

type auditDockerInstruction struct {
	keyword string
	args    []string
	raw     string
}

type auditMakeTarget struct {
	prerequisites []string
	recipes       []string
}

var (
	auditCredentialURLRe = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^/\s:@]+:[^@\s/]+@[^\s"']+`)
	auditPrivateKeyRe    = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	auditHighRiskTokenRe = regexp.MustCompile(`(?i)(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})`)
	auditSecretAssignRe  = regexp.MustCompile(`(?im)^\s*(?:ENV\s+)?([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[:=]\s*(.+?)\s*$`)
	auditGoBuildOutRe    = regexp.MustCompile(`-o\s+(\S+)\s+(\./[^\s&]+)`)
	auditMakeTargetRe    = regexp.MustCompile(`^([A-Za-z0-9_.-]+):(?:\s*(.*))?$`)
)

func auditRepoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatalf("resolve repository root: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, previewRootDockerfilePath)); err != nil {
		t.Fatalf("repository root %s does not contain %s: %v", root, previewRootDockerfilePath, err)
	}
	return root
}

func auditReadRepoFile(t *testing.T, root, rel string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	return string(raw)
}

func auditParseDockerfile(content string) []auditDockerInstruction {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	var logical []string
	var current strings.Builder
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if current.Len() == 0 && (trimmed == "" || strings.HasPrefix(trimmed, "#")) {
			continue
		}
		if strings.HasSuffix(trimmed, "\\") {
			current.WriteString(strings.TrimSpace(strings.TrimSuffix(trimmed, "\\")))
			current.WriteString(" ")
			continue
		}
		current.WriteString(trimmed)
		logical = append(logical, strings.TrimSpace(current.String()))
		current.Reset()
	}
	if current.Len() > 0 {
		logical = append(logical, strings.TrimSpace(current.String()))
	}

	var instructions []auditDockerInstruction
	for _, line := range logical {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		instructions = append(instructions, auditDockerInstruction{
			keyword: strings.ToUpper(fields[0]),
			args:    fields[1:],
			raw:     line,
		})
	}
	return instructions
}

func auditCopyParts(inst auditDockerInstruction) (sources []string, dest string, fromStage string, ok bool) {
	if inst.keyword != "COPY" {
		return nil, "", "", false
	}
	args := inst.args
	index := 0
	for index < len(args) && strings.HasPrefix(args[index], "--") {
		flag := strings.TrimPrefix(args[index], "--")
		if value, found := strings.CutPrefix(flag, "from="); found {
			fromStage = value
		}
		index++
	}
	rest := args[index:]
	if len(rest) < 2 {
		return nil, "", fromStage, false
	}
	return rest[:len(rest)-1], rest[len(rest)-1], fromStage, true
}

func auditAssertLocalCopySources(t *testing.T, root, contextDir string, instructions []auditDockerInstruction) {
	t.Helper()
	for _, inst := range instructions {
		sources, _, fromStage, ok := auditCopyParts(inst)
		if !ok || fromStage != "" {
			continue
		}
		for _, source := range sources {
			if source == "." || source == "./" {
				continue
			}
			if strings.HasPrefix(source, "/") {
				t.Errorf("%s: local COPY source %q must be relative to build context", contextDir, source)
				continue
			}
			full := filepath.Join(root, filepath.FromSlash(contextDir), filepath.FromSlash(source))
			if _, err := os.Stat(full); err != nil {
				t.Errorf("%s: COPY source %q not found in build context: %v", contextDir, source, err)
			}
		}
	}
}

func auditAssertStages(t *testing.T, file string, instructions []auditDockerInstruction) {
	t.Helper()
	stages := map[string]bool{}
	for _, inst := range instructions {
		if inst.keyword == "FROM" {
			if len(inst.args) == 0 {
				t.Errorf("%s: FROM without image", file)
				continue
			}
			image := inst.args[0]
			if !strings.Contains(image, ":") && !strings.Contains(image, "@") {
				t.Errorf("%s: FROM image %q must use an explicit tag or digest", file, image)
			}
			if strings.HasSuffix(image, ":latest") {
				t.Errorf("%s: FROM image %q must not use the floating latest tag", file, image)
			}
			if len(inst.args) >= 3 && strings.EqualFold(inst.args[1], "AS") {
				stages[inst.args[2]] = true
			}
			continue
		}
		if inst.keyword != "COPY" {
			continue
		}
		_, _, fromStage, ok := auditCopyParts(inst)
		if !ok || fromStage == "" {
			continue
		}
		if !stages[fromStage] && !strings.Contains(fromStage, ":") && !strings.Contains(fromStage, "@") {
			t.Errorf("%s: COPY --from=%s references an undeclared stage", file, fromStage)
		}
	}
}

func TestStaticAuditRootDockerfile(t *testing.T) {
	root := auditRepoRoot(t)
	content := auditReadRepoFile(t, root, previewRootDockerfilePath)
	instructions := auditParseDockerfile(content)

	auditAssertStages(t, previewRootDockerfilePath, instructions)
	auditAssertLocalCopySources(t, root, ".", instructions)

	goMod := auditReadRepoFile(t, root, "api/go.mod")
	goVersionRe := regexp.MustCompile(`(?m)^go\s+(\d+\.\d+)(?:\.\d+)?\s*$`)
	match := goVersionRe.FindStringSubmatch(goMod)
	if len(match) != 2 {
		t.Fatalf("api/go.mod does not declare a Go version")
	}
	if !strings.Contains(content, "FROM golang:"+match[1]) {
		t.Errorf("Dockerfile Go build image must match api/go.mod Go %s", match[1])
	}

	buildOutputs := map[string]bool{}
	var cmdRaw string
	for _, inst := range instructions {
		switch inst.keyword {
		case "RUN":
			if strings.Contains(inst.raw, "go build") {
				for _, output := range auditGoBuildOutRe.FindAllStringSubmatch(inst.raw, -1) {
					artifact, pkg := output[1], output[2]
					buildOutputs[artifact] = true
					pkgDir := filepath.Join(root, "api", filepath.FromSlash(strings.TrimPrefix(pkg, "./")))
					if _, err := os.Stat(filepath.Join(pkgDir, "main.go")); err != nil {
						t.Errorf("Dockerfile go build package %q has no main.go at %s", pkg, pkgDir)
					}
				}
			}
		case "CMD":
			cmdRaw = inst.raw
		}
	}
	if !buildOutputs["/out/server"] || !buildOutputs["/out/migrate"] {
		t.Errorf("Dockerfile go build outputs = %v, want /out/server and /out/migrate", buildOutputs)
	}

	runtimeCopies := map[string]string{}
	migrationsDest := ""
	for _, inst := range instructions {
		sources, dest, fromStage, ok := auditCopyParts(inst)
		if !ok {
			continue
		}
		if fromStage == "build" && len(sources) == 1 {
			runtimeCopies[sources[0]] = dest
		}
		if fromStage == "" && len(sources) == 1 && strings.HasPrefix(strings.TrimSuffix(sources[0], "/"), "api/migrations") {
			migrationsDest = dest
		}
	}
	for artifact := range buildOutputs {
		dest, copied := runtimeCopies[artifact]
		if !copied {
			t.Errorf("runtime stage does not copy build output %s", artifact)
			continue
		}
		if !strings.Contains(cmdRaw, dest) {
			t.Errorf("runtime CMD does not reference copied artifact %s", dest)
		}
	}
	if !strings.Contains(cmdRaw, "migrate up") {
		t.Errorf("runtime CMD must run migrate up before the server, got %q", cmdRaw)
	}
	migrateIndex := strings.Index(cmdRaw, "migrate up")
	serverIndex := strings.Index(cmdRaw, "/usr/local/bin/server")
	if migrateIndex < 0 || serverIndex < 0 || migrateIndex > serverIndex {
		t.Errorf("runtime CMD must run migrations before server, got %q", cmdRaw)
	}
	if migrationsDest == "" {
		t.Error("runtime stage does not copy api/migrations")
	} else {
		expectedMigrations := filepath.ToSlash(filepath.Clean(filepath.Join("/app", strings.TrimPrefix(migrationsDest, "./"))))
		if !strings.Contains(content, "MIGRATIONS_DIR="+expectedMigrations) {
			t.Errorf("runtime ENV MIGRATIONS_DIR must point to copied migrations path %s", expectedMigrations)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "api/migrations/schema_migrations.sql")); err != nil {
		t.Errorf("api/migrations/schema_migrations.sql is missing: %v", err)
	}
}

func TestStaticAuditWebDockerfile(t *testing.T) {
	root := auditRepoRoot(t)
	content := auditReadRepoFile(t, root, previewWebDockerfilePath)
	instructions := auditParseDockerfile(content)

	auditAssertStages(t, previewWebDockerfilePath, instructions)
	auditAssertLocalCopySources(t, root, "web", instructions)

	var cmdRaw string
	hasFrozenInstall := false
	hasBuild := false
	for _, inst := range instructions {
		if inst.keyword == "RUN" {
			if strings.Contains(inst.raw, "pnpm install --frozen-lockfile") {
				hasFrozenInstall = true
			}
			if strings.Contains(inst.raw, "pnpm build") {
				hasBuild = true
			}
		}
		if inst.keyword == "CMD" {
			cmdRaw = inst.raw
		}
	}
	if !hasFrozenInstall {
		t.Error("web Dockerfile must install with pnpm install --frozen-lockfile")
	}
	if !hasBuild {
		t.Error("web Dockerfile must run pnpm build")
	}
	if !strings.Contains(cmdRaw, "node_modules/next/dist/bin/next") || !strings.Contains(cmdRaw, "start") {
		t.Errorf("web runtime CMD must start the Next.js artifact, got %q", cmdRaw)
	}

	var pkg struct {
		Scripts      map[string]string `json:"scripts"`
		Dependencies map[string]string `json:"dependencies"`
	}
	if err := json.Unmarshal([]byte(auditReadRepoFile(t, root, "web/package.json")), &pkg); err != nil {
		t.Fatalf("parse web/package.json: %v", err)
	}
	if strings.TrimSpace(pkg.Scripts["build"]) == "" {
		t.Error("web/package.json must define a build script")
	}
	nextVersion := strings.TrimSpace(pkg.Dependencies["next"])
	if nextVersion == "" {
		t.Fatal("web/package.json must depend on next")
	}
	lockfile := auditReadRepoFile(t, root, "web/pnpm-lock.yaml")
	if !strings.Contains(lockfile, "next@"+nextVersion) {
		t.Errorf("web/pnpm-lock.yaml does not lock next@%s", nextVersion)
	}
}

func auditYAMLMap(t *testing.T, value any, label string) map[string]any {
	t.Helper()
	typed, ok := value.(map[string]any)
	if !ok {
		t.Fatalf("%s must be a YAML map, got %T", label, value)
	}
	return typed
}

func auditStringMap(t *testing.T, value any, label string) map[string]string {
	t.Helper()
	raw := auditYAMLMap(t, value, label)
	out := map[string]string{}
	for key, item := range raw {
		out[key] = fmt.Sprint(item)
	}
	return out
}

func auditServiceEnv(t *testing.T, service map[string]any, label string) map[string]string {
	t.Helper()
	raw, exists := service["environment"]
	if !exists {
		return map[string]string{}
	}
	if list, ok := raw.([]any); ok {
		out := map[string]string{}
		for _, item := range list {
			key, value, found := strings.Cut(fmt.Sprint(item), "=")
			if !found {
				value = ""
			}
			out[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
		return out
	}
	return auditStringMap(t, raw, label+".environment")
}

func auditServicePorts(t *testing.T, service map[string]any, label string) []string {
	t.Helper()
	raw, exists := service["ports"]
	if !exists {
		return nil
	}
	list, ok := raw.([]any)
	if !ok {
		t.Fatalf("%s.ports must be a list", label)
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		if mapping, ok := item.(map[string]any); ok {
			hostIP := fmt.Sprint(mapping["host_ip"])
			out = append(out, hostIP+":"+fmt.Sprint(mapping["published"])+":"+fmt.Sprint(mapping["target"]))
			continue
		}
		out = append(out, fmt.Sprint(item))
	}
	return out
}

func auditParseEnvFile(content string) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, value, found := strings.Cut(trimmed, "=")
		if !found {
			continue
		}
		value = strings.TrimSpace(value)
		value = strings.Trim(value, `"'`)
		out[strings.TrimSpace(key)] = value
	}
	return out
}

func TestStaticAuditPreviewCompose(t *testing.T) {
	root := auditRepoRoot(t)
	raw := auditReadRepoFile(t, root, previewComposePath)
	var document map[string]any
	if err := yaml.Unmarshal([]byte(raw), &document); err != nil {
		t.Fatalf("parse %s: %v", previewComposePath, err)
	}
	services := auditYAMLMap(t, document["services"], "services")
	for _, name := range []string{"db", "api", "web"} {
		if _, exists := services[name]; !exists {
			t.Fatalf("compose preview must define service %q", name)
		}
	}
	db := auditYAMLMap(t, services["db"], "services.db")
	api := auditYAMLMap(t, services["api"], "services.api")
	web := auditYAMLMap(t, services["web"], "services.web")

	dbImage := fmt.Sprint(db["image"])
	if !strings.Contains(dbImage, ":") || strings.HasSuffix(dbImage, ":latest") {
		t.Errorf("db image %q must be an explicit non-latest tag", dbImage)
	}
	if ports := auditServicePorts(t, db, "services.db"); len(ports) != 0 {
		t.Errorf("compose preview db service must not publish ports, got %v", ports)
	}

	for _, entry := range []struct {
		name    string
		service map[string]any
		context string
	}{
		{name: "api", service: api, context: "."},
		{name: "web", service: web, context: "./web"},
	} {
		build := auditYAMLMap(t, entry.service["build"], "services."+entry.name+".build")
		contextDir := fmt.Sprint(build["context"])
		if contextDir != entry.context {
			t.Errorf("%s build context = %q, want %q", entry.name, contextDir, entry.context)
			continue
		}
		dockerfile := fmt.Sprint(build["dockerfile"])
		if dockerfile == "" || dockerfile == "<nil>" {
			t.Fatalf("%s build must declare a dockerfile", entry.name)
		}
		contextPath := filepath.Join(root, filepath.FromSlash(contextDir))
		info, err := os.Stat(contextPath)
		if err != nil || !info.IsDir() {
			t.Errorf("%s build context %q is not a directory: %v", entry.name, contextDir, err)
			continue
		}
		if _, err := os.Stat(filepath.Join(contextPath, filepath.FromSlash(dockerfile))); err != nil {
			t.Errorf("%s dockerfile %q not found under context %q: %v", entry.name, dockerfile, contextDir, err)
		}
		for _, port := range auditServicePorts(t, entry.service, "services."+entry.name) {
			if !strings.HasPrefix(port, "127.0.0.1:") {
				t.Errorf("%s preview port %q must bind loopback 127.0.0.1", entry.name, port)
			}
		}
	}

	dbEnv := auditServiceEnv(t, db, "services.db")
	for _, key := range []string{"POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"} {
		if strings.TrimSpace(dbEnv[key]) == "" {
			t.Errorf("services.db environment must set %s", key)
		}
	}
	apiEnv := auditServiceEnv(t, api, "services.api")
	if strings.TrimSpace(apiEnv["API_PORT"]) == "" {
		t.Error("services.api environment must set API_PORT")
	}
	if strings.TrimSpace(apiEnv["DATABASE_URL"]) == "" {
		t.Error("services.api environment must set DATABASE_URL")
	} else {
		parsed, err := url.Parse(apiEnv["DATABASE_URL"])
		if err != nil {
			t.Errorf("services.api DATABASE_URL is not a valid URL: %v", err)
		} else {
			if parsed.Scheme != "postgres" && parsed.Scheme != "postgresql" {
				t.Errorf("services.api DATABASE_URL scheme = %q, want postgres/postgresql", parsed.Scheme)
			}
			if parsed.Hostname() != "db" {
				t.Errorf("services.api DATABASE_URL host = %q, want db", parsed.Hostname())
			}
			if parsed.Path != "/"+dbEnv["POSTGRES_DB"] {
				t.Errorf("services.api DATABASE_URL database path does not match services.db POSTGRES_DB")
			}
			if parsed.User == nil || parsed.User.Username() != dbEnv["POSTGRES_USER"] {
				t.Error("services.api DATABASE_URL username does not match services.db POSTGRES_USER")
			}
			password, hasPassword := "", false
			if parsed.User != nil {
				password, hasPassword = parsed.User.Password()
			}
			if !hasPassword || password != dbEnv["POSTGRES_PASSWORD"] {
				t.Error("services.api DATABASE_URL password does not match services.db POSTGRES_PASSWORD")
			}
		}
	}

	apiDepends := auditYAMLMap(t, api["depends_on"], "services.api.depends_on")
	dbDependency := auditYAMLMap(t, apiDepends["db"], "services.api.depends_on.db")
	if fmt.Sprint(dbDependency["condition"]) != "service_healthy" {
		t.Error("services.api must depend on db condition service_healthy")
	}
	webDepends := auditYAMLMap(t, web["depends_on"], "services.web.depends_on")
	apiDependency := auditYAMLMap(t, webDepends["api"], "services.web.depends_on.api")
	if fmt.Sprint(apiDependency["condition"]) != "service_healthy" {
		t.Error("services.web must depend on api condition service_healthy")
	}

	webEnv := auditServiceEnv(t, web, "services.web")
	apiInternalURL := strings.TrimSpace(webEnv["API_INTERNAL_URL"])
	if apiInternalURL == "" {
		t.Fatal("services.web environment must set API_INTERNAL_URL")
	}
	parsedAPIInternal, err := url.Parse(apiInternalURL)
	if err != nil {
		t.Errorf("services.web API_INTERNAL_URL is invalid: %v", err)
	} else if parsedAPIInternal.Hostname() != "api" || parsedAPIInternal.Port() != apiEnv["API_PORT"] {
		t.Errorf("services.web API_INTERNAL_URL must target api service port %s", apiEnv["API_PORT"])
	}

	dbHealth := auditYAMLMap(t, db["healthcheck"], "services.db.healthcheck")
	if !strings.Contains(fmt.Sprint(dbHealth["test"]), "pg_isready") {
		t.Error("services.db healthcheck must use pg_isready")
	}
	apiHealth := auditYAMLMap(t, api["healthcheck"], "services.api.healthcheck")
	apiHealthText := fmt.Sprint(apiHealth["test"])
	if !strings.Contains(apiHealthText, "/api/v1/health") {
		t.Error("services.api healthcheck must probe /api/v1/health")
	}
	routerSource := auditReadRepoFile(t, root, "api/internal/app/router.go")
	if !strings.Contains(routerSource, `"/api/v1/health"`) {
		t.Error("api healthcheck path /api/v1/health is not registered in router.go")
	}
	webHealth := auditYAMLMap(t, web["healthcheck"], "services.web.healthcheck")
	if !strings.Contains(fmt.Sprint(webHealth["test"]), "127.0.0.1:3000") {
		t.Error("services.web healthcheck must probe the local Next.js server on port 3000")
	}
	if _, err := os.Stat(filepath.Join(root, "web/app/page.tsx")); err != nil {
		t.Errorf("web root page referenced by healthcheck is missing: %v", err)
	}

	rootDockerfile := auditReadRepoFile(t, root, previewRootDockerfilePath)
	port, err := strconv.Atoi(apiEnv["API_PORT"])
	if err != nil {
		t.Errorf("services.api API_PORT is not numeric: %q", apiEnv["API_PORT"])
	} else if !strings.Contains(rootDockerfile, fmt.Sprintf("EXPOSE %d", port)) {
		t.Errorf("root Dockerfile must EXPOSE API_PORT %d", port)
	}
}

func auditSecretFindings(content string) map[string][]string {
	findings := map[string][]string{}
	add := func(kind string, matches []string) {
		if len(matches) > 0 {
			findings[kind] = matches
		}
	}
	add("credential-url", auditCredentialURLRe.FindAllString(content, -1))
	add("private-key", auditPrivateKeyRe.FindAllString(content, -1))
	add("high-risk-token", auditHighRiskTokenRe.FindAllString(content, -1))
	var assignments []string
	for _, match := range auditSecretAssignRe.FindAllStringSubmatch(content, -1) {
		value := strings.TrimSpace(match[2])
		if value == "" || strings.HasPrefix(value, "${") || value == `""` || value == "''" {
			continue
		}
		assignments = append(assignments, match[1])
	}
	add("literal-secret-assignment", assignments)
	return findings
}

func TestStaticAuditSecretScan(t *testing.T) {
	root := auditRepoRoot(t)

	for _, rel := range []string{previewRootDockerfilePath, previewWebDockerfilePath} {
		findings := auditSecretFindings(auditReadRepoFile(t, root, rel))
		if len(findings) > 0 {
			t.Errorf("%s contains secret findings: %v", rel, findings)
		}
	}

	// The starter preview may carry local-only fixture credentials. They are
	// acceptable only when every published port is loopback-only and the DB
	// service itself is never published; high-risk tokens and private keys are
	// always rejected.
	composeRaw := auditReadRepoFile(t, root, previewComposePath)
	envRaw := auditReadRepoFile(t, root, previewEnvExamplePath)
	for _, entry := range []struct {
		rel     string
		content string
	}{
		{rel: previewComposePath, content: composeRaw},
		{rel: previewEnvExamplePath, content: envRaw},
	} {
		findings := auditSecretFindings(entry.content)
		for _, kind := range []string{"private-key", "high-risk-token"} {
			if matches := findings[kind]; len(matches) > 0 {
				t.Errorf("%s contains forbidden %s findings (%d)", entry.rel, kind, len(matches))
			}
		}
	}

	var compose map[string]any
	if err := yaml.Unmarshal([]byte(composeRaw), &compose); err != nil {
		t.Fatalf("parse %s: %v", previewComposePath, err)
	}
	services := auditYAMLMap(t, compose["services"], "services")
	for name, rawService := range services {
		service := auditYAMLMap(t, rawService, "services."+name)
		env := auditServiceEnv(t, service, "services."+name)
		hasCredential := false
		for key, value := range env {
			if auditSecretAssignRe.MatchString(key+"="+value) || auditCredentialURLRe.MatchString(value) {
				hasCredential = true
			}
		}
		if !hasCredential {
			continue
		}
		for _, port := range auditServicePorts(t, service, "services."+name) {
			if !strings.HasPrefix(port, "127.0.0.1:") {
				t.Errorf("service %s carries fixture credentials but publishes non-loopback port %q", name, port)
			}
		}
	}

	envExample := auditParseEnvFile(envRaw)
	for key, value := range envExample {
		if !auditCredentialURLRe.MatchString(value) {
			continue
		}
		parsed, err := url.Parse(value)
		if err != nil {
			t.Errorf(".env.example %s is not a valid URL", key)
			continue
		}
		host := parsed.Hostname()
		if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			t.Errorf(".env.example %s must point to a local host, got %q", key, host)
		}
	}

	report := auditReadRepoFile(t, root, previewAuditReportPath)
	if findings := auditSecretFindings(report); len(findings) > 0 {
		t.Errorf("audit report must not contain secret findings: %v", findings)
	}
	lowerReport := strings.ToLower(report)
	if !strings.Contains(lowerReport, "kredensial") || !strings.Contains(lowerReport, "non-blocker") {
		t.Error("audit report must document local fixture credential findings as non-blocker")
	}
}

func TestStaticAuditEnvDocumentation(t *testing.T) {
	root := auditRepoRoot(t)
	report := auditReadRepoFile(t, root, previewAuditReportPath)
	required := []string{
		"API_PORT",
		"DATABASE_URL",
		"MIGRATIONS_DIR",
		"SESSION_TTL",
		"COOKIE_SECURE",
		"API_INTERNAL_URL",
		"POSTGRES_USER",
		"POSTGRES_PASSWORD",
		"POSTGRES_DB",
	}
	documentedSources := strings.Join([]string{
		auditReadRepoFile(t, root, previewEnvExamplePath),
		auditReadRepoFile(t, root, previewComposePath),
		auditReadRepoFile(t, root, previewRootDockerfilePath),
		auditReadRepoFile(t, root, previewWebDockerfilePath),
		auditReadRepoFile(t, root, "web/lib/api/server.ts"),
	}, "\n")
	for _, name := range required {
		if !strings.Contains(report, name) {
			t.Errorf("audit report must document required preview env %s", name)
		}
		if !strings.Contains(documentedSources, name) {
			t.Errorf("required preview env %s is not declared in any preview/runtime configuration or source file", name)
		}
	}
	if findings := auditSecretFindings(report); len(findings) > 0 {
		t.Errorf("audit report must document env without secret values: %v", findings)
	}
}

func auditParseMakefile(content string) map[string]auditMakeTarget {
	targets := map[string]auditMakeTarget{}
	current := ""
	for _, line := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		if strings.HasPrefix(line, "\t") {
			if current == "" {
				continue
			}
			target := targets[current]
			target.recipes = append(target.recipes, strings.TrimSpace(line))
			targets[current] = target
			continue
		}
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, ".") {
			current = ""
			continue
		}
		match := auditMakeTargetRe.FindStringSubmatch(trimmed)
		if len(match) == 0 {
			current = ""
			continue
		}
		current = match[1]
		target := targets[current]
		target.prerequisites = append(target.prerequisites, strings.Fields(match[2])...)
		targets[current] = target
	}
	return targets
}

func auditTargetRequiresDocker(name string, targets map[string]auditMakeTarget, visiting map[string]bool) bool {
	if visiting[name] {
		return false
	}
	visiting[name] = true
	target, exists := targets[name]
	if !exists {
		return false
	}
	for _, recipe := range target.recipes {
		lower := strings.ToLower(recipe)
		if strings.HasPrefix(lower, "docker ") || strings.HasPrefix(lower, "docker\t") || strings.Contains(lower, "docker-compose") || strings.Contains(lower, "docker build") {
			return true
		}
	}
	for _, prerequisite := range target.prerequisites {
		if prerequisite == "docker-build" {
			return true
		}
		if auditTargetRequiresDocker(prerequisite, targets, visiting) {
			return true
		}
	}
	return false
}

func TestStaticAuditVerificationDoesNotRequireDockerDaemon(t *testing.T) {
	root := auditRepoRoot(t)
	targets := auditParseMakefile(auditReadRepoFile(t, root, "Makefile"))
	if len(targets) == 0 {
		t.Fatal("failed to parse Makefile targets")
	}
	for _, target := range []string{"check", "lint", "test", "api-lint", "web-lint", "api-test", "web-test", "openapi-check", "e2e-test"} {
		if _, exists := targets[target]; !exists {
			t.Errorf("Makefile target %s is missing", target)
			continue
		}
		if auditTargetRequiresDocker(target, targets, map[string]bool{}) {
			t.Errorf("Makefile target %s must not require Docker or the Docker daemon", target)
		}
	}
	dockerBuild, exists := targets["docker-build"]
	if !exists {
		t.Fatal("Makefile manual target docker-build is missing")
	}
	hasDockerBuildCommand := false
	for _, recipe := range dockerBuild.recipes {
		if strings.Contains(recipe, "docker build") {
			hasDockerBuildCommand = true
		}
	}
	if !hasDockerBuildCommand {
		t.Error("manual docker-build target must stay explicit and separate from check/test")
	}

	var pkg struct {
		Scripts map[string]string `json:"scripts"`
	}
	if err := json.Unmarshal([]byte(auditReadRepoFile(t, root, "web/package.json")), &pkg); err != nil {
		t.Fatalf("parse web/package.json: %v", err)
	}
	for name, command := range pkg.Scripts {
		if strings.Contains(strings.ToLower(command), "docker") {
			t.Errorf("web script %s must not depend on Docker: %s", name, command)
		}
	}
}
