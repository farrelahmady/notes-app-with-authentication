// Package notes provides the persistence contract and PostgreSQL repository
// for user-owned notes. Every data access is scoped by the authenticated
// user's ID; note lookups and mutations never address a row by ID alone.
package notes

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Domain errors returned by note repositories. Unexpected PostgreSQL errors
// are mapped to ErrInternal without wrapping driver messages so SQL text and
// constraint names never leak to callers.
var (
	// ErrNotFound is returned when a note does not exist or belongs to a
	// different user. Both cases are intentionally indistinguishable.
	ErrNotFound = errors.New("note not found")

	// ErrInternal is returned for any unexpected database failure. Its message
	// intentionally carries no SQL or driver detail.
	ErrInternal = errors.New("database operation failed")
)

// Note is a persisted note row owned by exactly one user.
type Note struct {
	ID        int64
	UserID    int64
	Title     string
	Content   string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// Store is the persistence contract for user-owned notes. The caller supplies
// the authenticated user's ID for every operation; userID always originates
// from the session, never from request payload data.
type Store interface {
	Create(ctx context.Context, userID int64, title, content string) (Note, error)
	List(ctx context.Context, userID int64) ([]Note, error)
	Get(ctx context.Context, userID, noteID int64) (Note, error)
	Update(ctx context.Context, userID, noteID int64, title, content string) (Note, error)
	Delete(ctx context.Context, userID, noteID int64) (int64, error)
}

// SearchStore extends Store with an optional owner-scoped case-insensitive
// substring search. pattern must already be wrapped with wildcards and have
// LIKE metacharacters escaped by the caller; it is always bound as a query
// parameter and never interpolated into SQL.
type SearchStore interface {
	Store
	Search(ctx context.Context, userID int64, pattern string) ([]Note, error)
}

const (
	createNoteSQL = `
		INSERT INTO notes (user_id, title, content)
		VALUES ($1, $2, $3)
		RETURNING id, user_id, title, content, created_at, updated_at`

	listNotesByUserSQL = `
		SELECT id, user_id, title, content, created_at, updated_at
		FROM notes
		WHERE user_id = $1
		ORDER BY updated_at DESC, id DESC`

	searchNotesByUserSQL = `
		SELECT id, user_id, title, content, created_at, updated_at
		FROM notes
		WHERE user_id = $1
			AND (title ILIKE $2 ESCAPE E'\\' OR content ILIKE $2 ESCAPE E'\\')
		ORDER BY updated_at DESC, id DESC`

	getNoteForUserSQL = `
		SELECT id, user_id, title, content, created_at, updated_at
		FROM notes
		WHERE id = $1 AND user_id = $2`

	updateNoteForUserSQL = `
		UPDATE notes
		SET title = $3, content = $4, updated_at = now()
		WHERE id = $1 AND user_id = $2
		RETURNING id, user_id, title, content, created_at, updated_at`

	deleteNoteForUserSQL = `
		DELETE FROM notes
		WHERE id = $1 AND user_id = $2
		RETURNING id`
)

// PostgresStore is the PostgreSQL-backed implementation of Store.
type PostgresStore struct {
	db *sql.DB
}

var _ Store = (*PostgresStore)(nil)
var _ SearchStore = (*PostgresStore)(nil)

// NewPostgresStore returns a notes repository backed by the provided PostgreSQL
// database handle.
func NewPostgresStore(db *sql.DB) *PostgresStore {
	return &PostgresStore{db: db}
}

// Create inserts a note owned by userID and returns the full persisted row.
func (s *PostgresStore) Create(ctx context.Context, userID int64, title, content string) (Note, error) {
	var note Note
	err := s.db.QueryRowContext(ctx, createNoteSQL, userID, title, content).Scan(
		&note.ID,
		&note.UserID,
		&note.Title,
		&note.Content,
		&note.CreatedAt,
		&note.UpdatedAt,
	)
	if err != nil {
		return Note{}, ErrInternal
	}
	return normalizeNote(note), nil
}

// List returns only notes owned by userID ordered by updated_at DESC, then
// id DESC. It returns a non-nil empty slice when the user has no notes.
func (s *PostgresStore) List(ctx context.Context, userID int64) ([]Note, error) {
	rows, err := s.db.QueryContext(ctx, listNotesByUserSQL, userID)
	if err != nil {
		return nil, ErrInternal
	}
	defer rows.Close()

	notes := make([]Note, 0)
	for rows.Next() {
		var note Note
		if err := rows.Scan(
			&note.ID,
			&note.UserID,
			&note.Title,
			&note.Content,
			&note.CreatedAt,
			&note.UpdatedAt,
		); err != nil {
			return nil, ErrInternal
		}
		notes = append(notes, normalizeNote(note))
	}
	if err := rows.Err(); err != nil {
		return nil, ErrInternal
	}
	return notes, nil
}

// Search returns only notes owned by userID whose title or content matches
// pattern case-insensitively. The pattern is bound as a parameter and used with
// an explicit ESCAPE clause; a row matching both title and content still appears
// once. Ordering and the empty-slice behavior match List.
func (s *PostgresStore) Search(ctx context.Context, userID int64, pattern string) ([]Note, error) {
	rows, err := s.db.QueryContext(ctx, searchNotesByUserSQL, userID, pattern)
	if err != nil {
		return nil, ErrInternal
	}
	defer rows.Close()

	notes := make([]Note, 0)
	for rows.Next() {
		var note Note
		if err := rows.Scan(
			&note.ID,
			&note.UserID,
			&note.Title,
			&note.Content,
			&note.CreatedAt,
			&note.UpdatedAt,
		); err != nil {
			return nil, ErrInternal
		}
		notes = append(notes, normalizeNote(note))
	}
	if err := rows.Err(); err != nil {
		return nil, ErrInternal
	}
	return notes, nil
}

// Get returns the note identified by both noteID and userID. A missing note or
// a note owned by another user yields ErrNotFound.
func (s *PostgresStore) Get(ctx context.Context, userID, noteID int64) (Note, error) {
	var note Note
	err := s.db.QueryRowContext(ctx, getNoteForUserSQL, noteID, userID).Scan(
		&note.ID,
		&note.UserID,
		&note.Title,
		&note.Content,
		&note.CreatedAt,
		&note.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Note{}, ErrNotFound
		}
		return Note{}, ErrInternal
	}
	return normalizeNote(note), nil
}

// Update replaces title and content for the note identified by both noteID
// and userID, sets updated_at to now(), and returns the full persisted row. A
// missing note or a note owned by another user yields ErrNotFound and no row
// is modified.
func (s *PostgresStore) Update(ctx context.Context, userID, noteID int64, title, content string) (Note, error) {
	var note Note
	err := s.db.QueryRowContext(ctx, updateNoteForUserSQL, noteID, userID, title, content).Scan(
		&note.ID,
		&note.UserID,
		&note.Title,
		&note.Content,
		&note.CreatedAt,
		&note.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Note{}, ErrNotFound
		}
		return Note{}, ErrInternal
	}
	return normalizeNote(note), nil
}

// Delete removes the note identified by both noteID and userID and returns its
// ID. A missing note or a note owned by another user yields ErrNotFound and no
// row is deleted.
func (s *PostgresStore) Delete(ctx context.Context, userID, noteID int64) (int64, error) {
	var deletedID int64
	err := s.db.QueryRowContext(ctx, deleteNoteForUserSQL, noteID, userID).Scan(&deletedID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, ErrInternal
	}
	return deletedID, nil
}

func normalizeNote(note Note) Note {
	note.CreatedAt = note.CreatedAt.UTC()
	note.UpdatedAt = note.UpdatedAt.UTC()
	return note
}
