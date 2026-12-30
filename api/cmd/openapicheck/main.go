// Command openapicheck memvalidasi docs/api/openapi.yaml dan sinkronisasi ringan
// dengan route Go chi literal (quality gate repo proyek, bukan generic route registry).
package main

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

var routeRe = regexp.MustCompile(`\b[A-Za-z_][A-Za-z0-9_]*\.(Get|Post|Put|Patch|Delete|Head|Options)\(\s*"(/[^"]*)"`)
var methods = map[string]bool{
	"get": true, "post": true, "put": true, "patch": true, "delete": true, "head": true, "options": true,
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "openapi-check: "+format+"\n", args...)
	os.Exit(1)
}

func asMap(value any) (map[string]any, bool) {
	out, ok := value.(map[string]any)
	return out, ok
}

func resolvePointer(root map[string]any, ref string) bool {
	if !strings.HasPrefix(ref, "#/") {
		return true
	}
	var current any = root
	for _, raw := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		part := strings.ReplaceAll(strings.ReplaceAll(raw, "~1", "/"), "~0", "~")
		next, ok := asMap(current)
		if !ok {
			return false
		}
		value, exists := next[part]
		if !exists {
			return false
		}
		current = value
	}
	if list, ok := current.([]any); ok {
		_ = list
	}
	return true
}

func checkRefs(root map[string]any, node any) {
	switch typed := node.(type) {
	case map[string]any:
		for key, value := range typed {
			if key == "$ref" {
				if ref, ok := value.(string); ok && !resolvePointer(root, ref) {
					fail("local $ref tidak ditemukan: %s", ref)
				}
			}
			checkRefs(root, value)
		}
	case []any:
		for _, item := range typed {
			checkRefs(root, item)
		}
	}
}

func serverBase(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	base := parsed.Path
	if base == "" || base == "/" {
		return ""
	}
	return strings.TrimRight(base, "/")
}

func collectRoutes(apiDir string) map[string]bool {
	routes := map[string]bool{}
	_ = filepath.Walk(apiDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		if strings.HasSuffix(filepath.ToSlash(path), "/cmd/openapicheck/main.go") {
			return nil
		}
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			return nil
		}
		for _, match := range routeRe.FindAllStringSubmatch(string(data), -1) {
			method := strings.ToUpper(match[1])
			routes[method+" "+match[2]] = true
		}
		return nil
	})
	return routes
}

func main() {
	apiDir := "."
	if len(os.Args) > 1 {
		apiDir = os.Args[1]
	}
	specPath := filepath.Join(apiDir, "..", "docs", "api", "openapi.yaml")
	raw, err := os.ReadFile(specPath)
	if err != nil {
		fail("gagal membaca %s: %v", specPath, err)
	}
	var root map[string]any
	if err := yaml.Unmarshal(raw, &root); err != nil {
		fail("YAML invalid: %v", err)
	}
	if version, ok := root["openapi"].(string); !ok || !strings.HasPrefix(version, "3.") {
		fail("openapi harus string versi 3.x")
	}
	info, ok := asMap(root["info"])
	if !ok {
		fail("info wajib ada")
	}
	title, _ := info["title"].(string)
	infVersion, _ := info["version"].(string)
	if strings.TrimSpace(title) == "" || strings.TrimSpace(infVersion) == "" {
		fail("info.title dan info.version wajib non-empty")
	}
	paths, ok := asMap(root["paths"])
	if !ok || len(paths) == 0 {
		fail("paths wajib berisi minimal satu path")
	}
	checkRefs(root, root)

	docPaths := map[string]bool{}
	for path, rawItem := range paths {
		if !strings.HasPrefix(path, "/") {
			fail("path OpenAPI harus diawali '/': %s", path)
		}
		item, ok := asMap(rawItem)
		if !ok {
			fail("path item bukan object: %s", path)
		}
		for method, rawOp := range item {
			lower := strings.ToLower(method)
			if !methods[lower] {
				continue
			}
			op, ok := asMap(rawOp)
			if !ok {
				fail("operasi %s %s bukan object", strings.ToUpper(method), path)
			}
			if opID, _ := op["operationId"].(string); strings.TrimSpace(opID) == "" {
				fail("operasi %s %s wajib operationId", strings.ToUpper(method), path)
			}
			responses, ok := asMap(op["responses"])
			if !ok || len(responses) == 0 {
				fail("operasi %s %s wajib responses", strings.ToUpper(method), path)
			}
			docPaths[strings.ToUpper(method)+" "+path] = true
		}
	}

	bases := []string{""}
	if servers, ok := root["servers"].([]any); ok && len(servers) > 0 {
		var parsedBases []string
		seen := map[string]bool{}
		for _, rawServer := range servers {
			server, ok := asMap(rawServer)
			if !ok {
				continue
			}
			urlText, _ := server["url"].(string)
			base := serverBase(urlText)
			if !seen[base] {
				seen[base] = true
				parsedBases = append(parsedBases, base)
			}
		}
		if len(parsedBases) > 0 {
			bases = parsedBases
		}
	}

	routes := collectRoutes(apiDir)
	if len(routes) == 0 {
		fail("tidak menemukan route Go chi literal di %s", apiDir)
	}
	expandedDocs := map[string]bool{}
	for methodPath := range docPaths {
		parts := strings.SplitN(methodPath, " ", 2)
		for _, base := range bases {
			expandedDocs[parts[0]+" "+base+parts[1]] = true
		}
	}
	for key := range expandedDocs {
		if !routes[key] {
			fail("OpenAPI mendokumentasikan route tanpa pasangan Go: %s", key)
		}
	}
	basePrefixes := []string{"/api/"}
	for _, base := range bases {
		if base != "" {
			basePrefixes = append(basePrefixes, base+"/")
		}
	}
	for key := range routes {
		if !strings.Contains(key, " /api/") && !strings.Contains(key, " /health") {
			continue
		}
		inScope := false
		for _, prefix := range basePrefixes {
			if strings.Contains(key, " "+prefix) {
				inScope = true
				break
			}
		}
		if !inScope {
			continue
		}
		if !expandedDocs[key] {
			fail("route Go publik belum terdokumentasi di OpenAPI: %s", key)
		}
	}
	documented := make([]string, 0, len(docPaths))
	for key := range docPaths {
		documented = append(documented, key)
	}
	sort.Strings(documented)
	fmt.Printf("openapi-check: OK (%d operasi, %d route)\n", len(documented), len(routes))
}
