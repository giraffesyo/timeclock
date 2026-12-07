package clock

import (
	"errors"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/parallelworks/foundation/problem"
)

func TestSplitEntryPreservesWork(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	project, err := f.SaveProject(ctx, f.admin, uuid.Nil, ProjectInput{Name: "Build"})
	if err != nil {
		t.Fatal(err)
	}
	f.at("2026-10-01 23:15")
	if _, err := f.ClockIn(ctx, f.ada, &project.ID, "Review"); err != nil {
		t.Fatal(err)
	}
	f.at("2026-10-02 01:15")
	original, err := f.ClockOut(ctx, f.ada)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.SaveProject(ctx, f.admin, project.ID, ProjectInput{Name: project.Name, Archived: true}); err != nil {
		t.Fatal(err)
	}
	today := day(t, "2026-10-02")
	before, err := f.Summary(ctx, f.ada, "", today)
	if err != nil {
		t.Fatal(err)
	}

	splitAt := f.time("2026-10-02 00:00").Add(123456 * time.Microsecond)
	out, err := f.SplitEntry(ctx, f.boss, original.ID, splitAt)
	if err != nil {
		t.Fatal(err)
	}
	first, second := out.Entry, out.NewEntry
	if first.ID != original.ID || second.ID == original.ID || second.ID == uuid.Nil ||
		!first.StartedAt.Equal(original.StartedAt) || first.EndedAt == nil || !first.EndedAt.Equal(splitAt) ||
		!second.StartedAt.Equal(splitAt) || second.EndedAt == nil || !second.EndedAt.Equal(*original.EndedAt) {
		t.Fatalf("split of %+v at %v gave %+v and %+v", original, splitAt, first, second)
	}
	for _, e := range []Entry{first, second} {
		if e.PersonID != original.PersonID || e.Note != original.Note || e.ProjectID == nil || *e.ProjectID != project.ID || e.Source != original.Source || e.Locked {
			t.Errorf("split changed work details: %+v", e)
		}
	}
	after, err := f.Summary(ctx, f.ada, "", today)
	if err != nil || after.Regular != before.Regular || after.Overtime != before.Overtime || !slices.Equal(after.Days, before.Days) {
		t.Fatalf("splitting changed payroll: before %+v, after %+v (%v)", before, after, err)
	}
	log, _, err := f.Audit(ctx, asAuditor(f.admin), AuditQuery{PersonID: f.ada.ID, Limit: 10})
	if err != nil || len(log) != 1 || log[0].Action != "entry.split" || log[0].Actor != f.boss.ID {
		t.Fatalf("split audit = %+v, %v", log, err)
	}
	for key, id := range map[string]uuid.UUID{"before": original.ID, "after": first.ID, "newEntry": second.ID} {
		detail, _ := log[0].Detail[key].(map[string]any)
		if detail["id"] != id.String() {
			t.Errorf("split audit %s = %+v, want entry %s", key, detail, id)
		}
	}
}

func TestSplitEntryRefusals(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject = false })
	ctx := t.Context()
	original := f.work(f.ada, "2026-10-02 09:00", "2026-10-02 11:00")
	splitAt := f.time("2026-10-02 10:00")
	if _, err := f.SplitEntry(ctx, f.bob, original.ID, splitAt); err != nil {
		if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Status != http.StatusNotFound {
			t.Fatalf("peer splitting entry = %v, want not found", err)
		}
	} else {
		t.Fatal("peer split someone else's entry")
	}
	for _, bad := range []time.Time{original.StartedAt.Add(-time.Second), original.StartedAt, original.StartedAt.Add(time.Nanosecond), *original.EndedAt, original.EndedAt.Add(time.Second)} {
		_, err := f.SplitEntry(ctx, f.ada, original.ID, bad)
		wantSplitFieldError(t, err)
	}

	today := day(t, "2026-10-02")
	if _, err := f.Submit(ctx, f.ada, "", today); err != nil {
		t.Fatal(err)
	}
	_, err := f.SplitEntry(ctx, f.admin, original.ID, splitAt)
	wantProblem(t, err, "period_locked")
	entries, err := f.Entries(ctx, f.ada, "", today, today)
	if err != nil || len(entries) != 1 || entries[0].ID != original.ID || entries[0].EndedAt == nil || !entries[0].EndedAt.Equal(*original.EndedAt) {
		t.Fatalf("refused split changed entries: %+v, %v", entries, err)
	}

	running, err := f.ClockIn(ctx, f.bob, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	f.at("2026-10-02 18:00")
	_, err = f.SplitEntry(ctx, f.bob, running.ID, running.StartedAt.Add(time.Minute))
	wantSplitFieldError(t, err)
	stillRunning, err := f.Running(ctx, f.bob)
	if err != nil || stillRunning == nil || stillRunning.ID != running.ID {
		t.Fatalf("refused split changed running entry: %+v, %v", stillRunning, err)
	}
}

func wantSplitFieldError(t *testing.T, err error) {
	t.Helper()
	wantProblem(t, err, problem.Validation.Code)
	p, _ := errors.AsType[*problem.Problem](err)
	if len(p.Errors) != 1 || p.Errors[0].Code != problem.Invalid.Code || p.Errors[0].Pointer != problem.Pointer("splitAt") {
		t.Fatalf("split error details = %+v", p.Errors)
	}
}

func TestSplitEntryRollsBackIfAuditFails(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject = false })
	ctx := t.Context()
	original := f.work(f.ada, "2026-10-02 09:00", "2026-10-02 11:00")
	if _, err := f.pool.Exec(ctx, globalSQL+`ALTER TABLE audit_log ADD CONSTRAINT reject_entry_split CHECK (action <> 'entry.split')`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.SplitEntry(ctx, f.ada, original.ID, f.time("2026-10-02 10:00")); err == nil {
		t.Fatal("split succeeded without an audit record")
	}
	today := day(t, "2026-10-02")
	entries, err := f.Entries(ctx, f.ada, "", today, today)
	if err != nil || len(entries) != 1 || entries[0].ID != original.ID || entries[0].EndedAt == nil || !entries[0].EndedAt.Equal(*original.EndedAt) {
		t.Fatalf("failed split changed entries: %+v, %v", entries, err)
	}
}
