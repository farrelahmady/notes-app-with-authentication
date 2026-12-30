package store

import (
	"errors"
	"strings"
	"testing"

	"github.com/lib/pq"
)

func TestIsConstraintViolationRequiresCodeAndConstraint(t *testing.T) {
	cases := []struct {
		name       string
		err        error
		code       string
		constraint string
		want       bool
	}{
		{
			name:       "matching unique email violation",
			err:        &pq.Error{Code: pgUniqueViolation, Constraint: usersEmailUniqueConstraint},
			code:       pgUniqueViolation,
			constraint: usersEmailUniqueConstraint,
			want:       true,
		},
		{
			name:       "wrapped matching violation",
			err:        errors.Join(errors.New("context"), &pq.Error{Code: pgUniqueViolation, Constraint: usersEmailUniqueConstraint}),
			code:       pgUniqueViolation,
			constraint: usersEmailUniqueConstraint,
			want:       true,
		},
		{
			name:       "different constraint",
			err:        &pq.Error{Code: pgUniqueViolation, Constraint: sessionsTokenHashUniqueConstraint},
			code:       pgUniqueViolation,
			constraint: usersEmailUniqueConstraint,
			want:       false,
		},
		{
			name:       "different code",
			err:        &pq.Error{Code: pgForeignKeyViolation, Constraint: sessionsUserIDForeignKey},
			code:       pgUniqueViolation,
			constraint: sessionsUserIDForeignKey,
			want:       false,
		},
		{
			name:       "non-driver error",
			err:        errors.New("not a pq error"),
			code:       pgUniqueViolation,
			constraint: usersEmailUniqueConstraint,
			want:       false,
		},
		{
			name:       "nil error",
			err:        nil,
			code:       pgUniqueViolation,
			constraint: usersEmailUniqueConstraint,
			want:       false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isConstraintViolation(tc.err, tc.code, tc.constraint); got != tc.want {
				t.Fatalf("isConstraintViolation() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestDomainErrorsDoNotExposeDriverDetails(t *testing.T) {
	for _, err := range []error{
		ErrEmailAlreadyExists,
		ErrTokenHashAlreadyExists,
		ErrUserNotFound,
		ErrInternal,
	} {
		msg := strings.ToLower(err.Error())
		for _, forbidden := range []string{"select ", "insert ", "23505", "23503", "constraint", "postgres"} {
			if strings.Contains(msg, forbidden) {
				t.Errorf("error %q leaks internal detail %q", err, forbidden)
			}
		}
	}
}
