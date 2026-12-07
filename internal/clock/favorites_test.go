package clock

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/parallelworks/foundation/problem"

	"github.com/giraffesyo/timeclock/host"
)

func TestFavoritesAreOrderedAndPrivate(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	project, err := f.SaveProject(ctx, f.admin, uuid.Nil, ProjectInput{Name: "Build"})
	if err != nil {
		t.Fatal(err)
	}
	first, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "  Review  "})
	if err != nil || first.Note != "Review" || first.ProjectID != nil {
		t.Fatalf("pinned favorite = %+v, %v", first, err)
	}
	second, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review", ProjectID: &project.ID})
	if err != nil || second.ID == first.ID || !sameProject(second.ProjectID, &project.ID) {
		t.Fatalf("same note on another project = %+v, %v", second, err)
	}
	again, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review"})
	if err != nil || again.ID != first.ID {
		t.Fatalf("re-pinned favorite = %+v, %v", again, err)
	}
	assertIDs := func(s *Service, actor Actor, want ...uuid.UUID) {
		t.Helper()
		favorites, err := s.Favorites(ctx, actor)
		ids := make([]uuid.UUID, 0, len(favorites))
		for _, favorite := range favorites {
			ids = append(ids, favorite.ID)
		}
		if err != nil || !slices.Equal(ids, want) {
			t.Fatalf("favorites for %s = %v, %v; want %v", actor.ID, ids, err, want)
		}
	}
	assertIDs(f.Service, f.ada, first.ID, second.ID)
	assertIDs(f.Service, f.admin)
	_, err = f.ActivateFavorite(ctx, f.admin, first.ID)
	wantProblem(t, err, "not_found")
	wantProblem(t, f.UnpinFavorite(ctx, f.admin, first.ID), "not_found")

	ws, err := f.EnsureWorkspace(ctx, "other")
	if err != nil {
		t.Fatal(err)
	}
	other := f.In(ws.ID)
	otherAda, err := other.Sync(ctx, host.Person{ID: f.ada.ID, Name: f.ada.Name})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs(other, otherAda)
	_, err = other.ActivateFavorite(ctx, otherAda, second.ID)
	wantProblem(t, err, "not_found")
	wantProblem(t, other.UnpinFavorite(ctx, otherAda, second.ID), "not_found")
	_, err = other.PinFavorite(ctx, otherAda, FavoriteInput{Note: "Review", ProjectID: &project.ID})
	wantProblem(t, err, problem.Validation.Code)
	independent, err := other.PinFavorite(ctx, otherAda, FavoriteInput{Note: "Review"})
	if err != nil || independent.ID == first.ID {
		t.Fatalf("same note in another workspace = %+v, %v", independent, err)
	}
	assertIDs(f.Service, f.ada, first.ID, second.ID)
	assertIDs(other, otherAda, independent.ID)

	if err := f.UnpinFavorite(ctx, f.ada, first.ID); err != nil {
		t.Fatal(err)
	}
	repinned, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review"})
	if err != nil || repinned.ID == first.ID {
		t.Fatalf("re-pinned after removing = %+v, %v", repinned, err)
	}
	assertIDs(f.Service, f.ada, second.ID, repinned.ID)
	if err := f.DeleteProject(ctx, f.admin, project.ID); err != nil {
		t.Fatal(err)
	}
	assertIDs(f.Service, f.ada, repinned.ID)
}

func TestPinFavoriteIsIdempotentConcurrently(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	longNote := strings.Repeat("🎨", 2000)
	results := make(chan struct {
		favorite Favorite
		err      error
	}, 2)
	for range 2 {
		go func() {
			favorite, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: longNote})
			results <- struct {
				favorite Favorite
				err      error
			}{favorite, err}
		}()
	}
	first, second := <-results, <-results
	if first.err != nil || second.err != nil || first.favorite.ID != second.favorite.ID {
		t.Fatalf("concurrent pins: %v (%v), %v (%v)", first.favorite.ID, first.err, second.favorite.ID, second.err)
	}
	_, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: longNote + "a"})
	wantProblem(t, err, problem.Validation.Code)
	_, err = f.PinFavorite(ctx, f.ada, FavoriteInput{Note: " \t\n "})
	wantProblem(t, err, problem.Validation.Code)
}

func TestActivateFavoriteStartsSplitsAndNoOps(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.settings(func(s *Settings) { s.RequireProject = false })
	project, err := f.SaveProject(ctx, f.admin, uuid.Nil, ProjectInput{Name: "Build"})
	if err != nil {
		t.Fatal(err)
	}
	first, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review", ProjectID: &project.ID})
	if err != nil {
		t.Fatal(err)
	}
	started, err := f.ActivateFavorite(ctx, f.ada, first.ID)
	if err != nil || started.PersonID != f.ada.ID || started.ProjectID != nil || started.Note != first.Note || started.EndedAt != nil {
		t.Fatalf("start from favorite = %+v, %v", started, err)
	}
	next, err := f.ActivateFavorite(ctx, f.ada, second.ID)
	if err != nil || next.ID == started.ID || next.Note != second.Note || !sameProject(next.ProjectID, &project.ID) || next.EndedAt != nil ||
		!next.StartedAt.After(started.StartedAt) || next.StartedAt.Sub(started.StartedAt) >= time.Minute {
		t.Fatalf("same-second switch to favorite = %+v, %v (previous = %+v)", next, err, started)
	}
	f.clock = f.clock.Add(2 * time.Minute)
	again, err := f.ActivateFavorite(ctx, f.ada, second.ID)
	if err != nil || again.ID != next.ID || !again.StartedAt.Equal(next.StartedAt) {
		t.Fatalf("same pair should not split: %+v, %v", again, err)
	}
	today := day(t, "2026-10-02")
	entries, err := f.Entries(ctx, f.ada, "", today, today)
	if err != nil || len(entries) != 2 || entries[0].ID != started.ID || entries[0].EndedAt == nil ||
		!entries[0].EndedAt.Equal(next.StartedAt) || entries[0].ProjectID != nil || entries[0].Note != first.Note || entries[1].ID != next.ID {
		t.Fatalf("activation history = %+v, %v", entries, err)
	}
}

func TestActivateFavoriteRollsBackWhenReplacementFails(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.settings(func(s *Settings) { s.RequireProject = false })
	started, err := f.ClockIn(ctx, f.ada, nil, "Build")
	if err != nil {
		t.Fatal(err)
	}
	favorite, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, globalSQL+`ALTER TABLE time_entries ADD CONSTRAINT reject_favorite_replacement CHECK (note <> 'Review')`); err != nil {
		t.Fatal(err)
	}
	f.clock = f.clock.Add(15 * time.Second)
	if _, err := f.ActivateFavorite(ctx, f.ada, favorite.ID); err == nil {
		t.Fatal("activation succeeded without inserting the replacement")
	}
	if e, err := f.Running(ctx, f.ada); err != nil || e == nil || e.ID != started.ID || e.Note != started.Note || !e.StartedAt.Equal(started.StartedAt) {
		t.Fatalf("failed activation changed the clock: %+v, %v", e, err)
	}
}

func TestActivateFavoriteRespectsRequirementsAndLocks(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	f.settings(func(s *Settings) { s.RequireDescription = true })
	project, err := f.SaveProject(ctx, f.admin, uuid.Nil, ProjectInput{Name: "Build"})
	if err != nil {
		t.Fatal(err)
	}
	favorite, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review", ProjectID: &project.ID})
	if err != nil {
		t.Fatal(err)
	}
	projectless, err := f.PinFavorite(ctx, f.ada, FavoriteInput{Note: "Review"})
	if err != nil {
		t.Fatal(err)
	}
	blank, err := f.PinFavorite(ctx, f.ada, FavoriteInput{ProjectID: &project.ID})
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.ActivateFavorite(ctx, f.ada, projectless.ID)
	wantProblem(t, err, "project_required")
	_, err = f.ActivateFavorite(ctx, f.ada, blank.ID)
	wantProblem(t, err, "description_required")

	first, err := f.ClockIn(ctx, f.ada, &project.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.ActivateFavorite(ctx, f.ada, favorite.ID)
	wantProblem(t, err, "description_required")
	if e, err := f.Running(ctx, f.ada); err != nil || e == nil || e.ID != first.ID || e.Note != "" {
		t.Fatalf("refused switch changed the clock: %+v, %v", e, err)
	}
	if _, err := f.UpdateEntry(ctx, f.ada, first.ID, EntryInput{StartedAt: first.StartedAt, Note: "Build", ProjectID: &project.ID}); err != nil {
		t.Fatal(err)
	}

	// The submission API normally disallows this state. Simulate a prior
	// period locked by an import so the active span crosses the lock.
	if _, err := f.pool.Exec(ctx, `INSERT INTO timesheets (id, workspace_id, person_id, period_start, period_end, status)
		VALUES ($1, $W, $2, '2026-09-28', '2026-10-11', 'approved')`, newID(), f.ada.ID); err != nil {
		t.Fatal(err)
	}
	f.at("2026-10-12 17:00")
	_, err = f.ActivateFavorite(ctx, f.ada, favorite.ID)
	wantProblem(t, err, "period_locked")
	if e, err := f.Running(ctx, f.ada); err != nil || e == nil || e.ID != first.ID || e.Note != "Build" {
		t.Fatalf("refused switch changed the clock: %+v, %v", e, err)
	}

	if _, err := f.SaveProject(ctx, f.admin, project.ID, ProjectInput{Name: project.Name, Archived: true}); err != nil {
		t.Fatal(err)
	}
	_, err = f.ActivateFavorite(ctx, f.ada, favorite.ID)
	wantProblem(t, err, "project_archived")
}
