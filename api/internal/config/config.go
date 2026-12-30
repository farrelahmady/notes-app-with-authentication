// Package config loads and validates runtime configuration for the API.
package config

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
)

// Session configuration environment variable names and defaults.
const (
	EnvSessionTTL       = "SESSION_TTL"
	EnvCookieSecure     = "COOKIE_SECURE"
	DefaultSessionTTL   = 168 * time.Hour
	DefaultCookieSecure = false
)

// SessionConfig holds validated session configuration.
type SessionConfig struct {
	TTL          time.Duration
	CookieSecure bool
}

// LoadSessionConfig reads SESSION_TTL and COOKIE_SECURE from the process
// environment and validates them.
func LoadSessionConfig() (SessionConfig, error) {
	return ParseSessionConfig(os.Getenv(EnvSessionTTL), os.Getenv(EnvCookieSecure))
}

// ParseSessionConfig parses and validates raw SESSION_TTL and COOKIE_SECURE
// values. Empty values fall back to DefaultSessionTTL and DefaultCookieSecure.
// SESSION_TTL must be a valid Go duration greater than zero; COOKIE_SECURE must
// be a boolean when present.
func ParseSessionConfig(rawSessionTTL, rawCookieSecure string) (SessionConfig, error) {
	cfg := SessionConfig{
		TTL:          DefaultSessionTTL,
		CookieSecure: DefaultCookieSecure,
	}

	if value := strings.TrimSpace(rawSessionTTL); value != "" {
		ttl, err := time.ParseDuration(value)
		if err != nil {
			return SessionConfig{}, errors.New("invalid SESSION_TTL: must be a valid Go duration")
		}
		if ttl <= 0 {
			return SessionConfig{}, errors.New("invalid SESSION_TTL: must be greater than 0")
		}
		cfg.TTL = ttl
	}

	if value := strings.TrimSpace(rawCookieSecure); value != "" {
		secure, err := strconv.ParseBool(value)
		if err != nil {
			return SessionConfig{}, errors.New("invalid COOKIE_SECURE: must be true or false")
		}
		cfg.CookieSecure = secure
	}

	return cfg, nil
}
