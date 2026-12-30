package config

import (
	"testing"
	"time"
)

func TestParseSessionConfigDefaults(t *testing.T) {
	cfg, err := ParseSessionConfig("", "")
	if err != nil {
		t.Fatalf("ParseSessionConfig() error = %v", err)
	}
	if cfg.TTL != 168*time.Hour {
		t.Fatalf("default TTL = %v, want 168h", cfg.TTL)
	}
	if cfg.CookieSecure != false {
		t.Fatalf("default CookieSecure = %v, want false", cfg.CookieSecure)
	}
}

func TestParseSessionConfigOverrides(t *testing.T) {
	cfg, err := ParseSessionConfig("24h30m", "true")
	if err != nil {
		t.Fatalf("ParseSessionConfig() error = %v", err)
	}
	if cfg.TTL != 24*time.Hour+30*time.Minute {
		t.Fatalf("TTL = %v, want 24h30m", cfg.TTL)
	}
	if !cfg.CookieSecure {
		t.Fatal("CookieSecure = false, want true")
	}

	cfg, err = ParseSessionConfig(" 1h ", " false ")
	if err != nil {
		t.Fatalf("ParseSessionConfig() with whitespace error = %v", err)
	}
	if cfg.TTL != time.Hour || cfg.CookieSecure {
		t.Fatalf("cfg = %+v, want 1h/false", cfg)
	}
}

func TestParseSessionConfigRejectsInvalidTTL(t *testing.T) {
	for _, raw := range []string{"0s", "0", "-1h", "not-a-duration"} {
		if _, err := ParseSessionConfig(raw, ""); err == nil {
			t.Fatalf("ParseSessionConfig(%q) = nil error, want error", raw)
		}
	}
}

func TestParseSessionConfigRejectsInvalidCookieSecure(t *testing.T) {
	for _, raw := range []string{"yes", "2", "secure"} {
		if _, err := ParseSessionConfig("", raw); err == nil {
			t.Fatalf("ParseSessionConfig(cookieSecure=%q) = nil error, want error", raw)
		}
	}
}

func TestLoadSessionConfigReadsEnvironment(t *testing.T) {
	t.Setenv(EnvSessionTTL, "")
	t.Setenv(EnvCookieSecure, "")
	cfg, err := LoadSessionConfig()
	if err != nil {
		t.Fatalf("LoadSessionConfig() defaults error = %v", err)
	}
	if cfg.TTL != DefaultSessionTTL || cfg.CookieSecure != DefaultCookieSecure {
		t.Fatalf("defaults = %+v, want TTL=%v CookieSecure=%v", cfg, DefaultSessionTTL, DefaultCookieSecure)
	}

	t.Setenv(EnvSessionTTL, "12h")
	t.Setenv(EnvCookieSecure, "true")
	cfg, err = LoadSessionConfig()
	if err != nil {
		t.Fatalf("LoadSessionConfig() override error = %v", err)
	}
	if cfg.TTL != 12*time.Hour || !cfg.CookieSecure {
		t.Fatalf("override = %+v, want 12h/true", cfg)
	}
}
