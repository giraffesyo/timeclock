package clock

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Favorite is a note and project the caller pinned for their own use.
type Favorite struct {
	ID        uuid.UUID  `json:"id"`
	Note      string     `json:"note"`
	ProjectID *uuid.UUID `json:"projectId,omitempty"`
}

// FavoriteInput is a combination with a note, a project, or both.
type FavoriteInput struct {
	Note      string     `json:"note,omitempty" maxLength:"2000"`
	ProjectID *uuid.UUID `json:"projectId,omitempty"`
}

const favoriteSelect = `SELECT id, note, project_id FROM clock_favorites WHERE workspace_id = $W AND person_id = $1`

// Favorites lists the caller's favorites in pin order.
func (s *Service) Favorites(ctx context.Context, actor Actor) ([]Favorite, error) {
	rows, err := s.pool.Query(ctx, favoriteSelect+` ORDER BY pin_order`, actor.ID)
	if err != nil {
		return nil, fmt.Errorf("list clock favorites: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Favorite])
	if err != nil {
		return nil, fmt.Errorf("list clock favorites: %w", err)
	}
	return out, nil
}

// PinFavorite adds a combination once without changing the order of existing favorites.
func (s *Service) PinFavorite(ctx context.Context, actor Actor, in FavoriteInput) (Favorite, error) {
	in.Note = strings.TrimSpace(in.Note)
	if in.Note == "" && in.ProjectID == nil {
		return Favorite{}, requiredField("note")
	}
	if !utf8.ValidString(in.Note) || strings.ContainsRune(in.Note, 0) || utf8.RuneCountInString(in.Note) > 2000 {
		return Favorite{}, invalidField("note", "must be valid text of at most 2000 characters")
	}
	var out Favorite
	// Serialize pins even for an exact pair with no project or a long note.
	err := s.tx(ctx, actor.ID, func(tx querier) error {
		out.Note, out.ProjectID = in.Note, in.ProjectID
		err := tx.QueryRow(ctx, `SELECT id FROM clock_favorites WHERE workspace_id = $W AND person_id = $1
			AND note = $2 AND project_id IS NOT DISTINCT FROM $3`, actor.ID, in.Note, in.ProjectID).Scan(&out.ID)
		if err == nil {
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("read clock favorite: %w", err)
		}
		if err := checkProject(ctx, tx, Settings{}, in.ProjectID); err != nil {
			return err
		}
		out.ID = newID()
		if _, err := tx.Exec(ctx, `INSERT INTO clock_favorites (workspace_id, person_id, id, note, project_id)
			VALUES ($W, $1, $2, $3, $4)`, actor.ID, out.ID, in.Note, in.ProjectID); err != nil {
			if isForeignKeyViolation(err) {
				return invalidField("projectId", "no such project")
			}
			return fmt.Errorf("pin clock favorite: %w", err)
		}
		return nil
	})
	return out, err
}

// UnpinFavorite removes a caller's favorite without changing their clock.
func (s *Service) UnpinFavorite(ctx context.Context, actor Actor, id uuid.UUID) error {
	return s.tx(ctx, actor.ID, func(tx querier) error {
		tag, err := tx.Exec(ctx, `DELETE FROM clock_favorites WHERE workspace_id = $W AND person_id = $1 AND id = $2`, actor.ID, id)
		if err != nil {
			return fmt.Errorf("unpin clock favorite: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return notFound("favorite")
		}
		return nil
	})
}

// ActivateFavorite starts the caller's clock on a favorite, keeping any
// time already tracked. Activating the same work again leaves it alone.
func (s *Service) ActivateFavorite(ctx context.Context, actor Actor, id uuid.UUID) (Entry, error) {
	var out Entry
	err := s.tx(ctx, actor.ID, func(tx querier) error {
		var favorite Favorite
		err := tx.QueryRow(ctx, favoriteSelect+` AND id = $2`, actor.ID, id).Scan(&favorite.ID, &favorite.Note, &favorite.ProjectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound("favorite")
		}
		if err != nil {
			return fmt.Errorf("read clock favorite: %w", err)
		}
		cfg, err := settings(ctx, tx)
		if err != nil {
			return err
		}
		running, err := runningEntry(ctx, tx, cfg.Timezone, actor.ID)
		if err != nil {
			return err
		}
		if running != nil && running.Note == favorite.Note && sameProject(running.ProjectID, favorite.ProjectID) {
			out = *running
			return nil
		}
		if err := checkProject(ctx, tx, cfg, favorite.ProjectID); err != nil {
			return err
		}
		if err := checkDescription(cfg, favorite.Note); err != nil {
			return err
		}
		start := s.now().Truncate(time.Second)
		if running != nil {
			// Always switch work, even when the previous clock started in the
			// same second. Both sides of the boundary use database precision.
			start = s.now().Truncate(time.Microsecond)
			if !start.After(running.StartedAt) {
				start = running.StartedAt.Add(time.Microsecond)
			}
			if err := checkDescription(cfg, running.Note); err != nil {
				return err
			}
			if cfg.RequireProject && running.ProjectID == nil {
				return ErrProjectRequired.New("")
			}
			if err := s.checkSpan(ctx, tx, cfg, actor.ID, running.StartedAt, &start); err != nil {
				return err
			}
			if err := finishClock(ctx, tx, running.ID, start); err != nil {
				return fmt.Errorf("stop running clock: %w", err)
			}
		}
		entryID, err := s.startClock(ctx, tx, cfg, actor.ID, favorite.ProjectID, favorite.Note, start)
		if err != nil {
			if isForeignKeyViolation(err) {
				return invalidField("projectId", "no such project")
			}
			return err
		}
		out, err = scanEntry(tx.QueryRow(ctx, entrySelect+` WHERE e.id = $2 AND e.workspace_id = $W`, cfg.Timezone, entryID))
		return err
	})
	return out, err
}
