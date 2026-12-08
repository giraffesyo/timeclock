package clock

import (
	"testing"

	"github.com/google/uuid"
)

func TestTimeOffReport(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ApproveTimeOff = false, false })
	ctx := t.Context()
	record := func(who Actor, typeID uuid.UUID, kind, d string, hours float64) []TimeOff {
		t.Helper()
		off, err := f.RequestTimeOff(ctx, who, TimeOffInput{TypeID: typeID, Kind: kind, From: day(t, d), To: day(t, d), Hours: hours})
		if err != nil {
			t.Fatal(err)
		}
		return off
	}
	report := func(who Actor, from, to string) map[string]map[string]TimeOffTotals {
		t.Helper()
		rows, err := f.TimeOffReport(ctx, who, day(t, from), day(t, to))
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]map[string]TimeOffTotals{}
		for _, r := range rows {
			if out[r.PersonID] == nil {
				out[r.PersonID] = map[string]TimeOffTotals{}
			}
			out[r.PersonID][r.TypeName] = r
		}
		return out
	}
	leave, err := f.SaveTimeOffType(ctx, f.admin, uuid.Nil, TimeOffTypeInput{Name: "Extended leave", PaysAs: Separate})
	if err != nil {
		t.Fatal(err)
	}

	// Today is Friday, Oct 2: before it is taken, after it is booked.
	record(f.ada, uuid.Nil, Vacation, "2026-09-29", 8)
	record(f.ada, uuid.Nil, Sick, "2026-09-30", 4)
	record(f.ada, uuid.Nil, Vacation, "2026-10-06", 8)
	record(f.ada, uuid.Nil, Vacation, "2025-12-31", 8)
	record(f.bob, uuid.Nil, Sick, "2026-09-29", 8)
	record(f.bob, leave.ID, "", "2026-09-28", 8)
	record(f.boss, uuid.Nil, Vacation, "2026-09-28", 8)
	// Waiting for a decision: pending. Rejected: left out.
	f.settings(func(s *Settings) { s.ApproveTimeOff = true })
	record(f.ada, uuid.Nil, Vacation, "2026-10-01", 8)
	rejected := record(f.bob, uuid.Nil, Vacation, "2026-10-01", 8)
	if _, err := f.DecideTimeOff(ctx, f.boss, rejected[0].ID, false, "No"); err != nil {
		t.Fatal(err)
	}

	got := report(f.admin, "2026-01-01", "2026-12-31")
	if v := got["ada"]["Vacation"]; v.Taken != 8 || v.Booked != 8 || v.Pending != 8 || v.Kind != Vacation || !v.Active {
		t.Fatalf("ada's vacation = %+v; want 8 taken, 8 booked, 8 pending", v)
	}
	if s := got["ada"]["Sick"]; s.Taken != 4 || s.Booked != 0 || s.Pending != 0 {
		t.Fatalf("ada's sick = %+v", s)
	}
	if b := got["bob"]; b["Sick"].Taken != 8 || b["Extended leave"].Taken != 8 || b["Extended leave"].Kind != Separate {
		t.Fatalf("bob = %+v", b)
	}
	if _, ok := got["bob"]["Vacation"]; ok {
		t.Fatal("rejected time off is left out")
	}
	if len(got) != 3 {
		t.Fatalf("people with time off = %d, want ada, bob and boss: %+v", len(got), got)
	}
	// Last year's is apart.
	if v := report(f.admin, "2025-01-01", "2025-12-31")["ada"]["Vacation"]; v.Taken != 8 || len(report(f.admin, "2025-01-01", "2025-12-31")) != 1 {
		t.Fatalf("2025 = %+v", v)
	}

	// Someone no longer active still shows for what they took.
	if _, err := f.UpdatePerson(ctx, f.admin, "bob", PersonUpdate{Active: false, ManagerID: "boss"}); err != nil {
		t.Fatal(err)
	}
	if b := report(f.admin, "2026-01-01", "2026-12-31")["bob"]["Sick"]; b.Active || b.Taken != 8 {
		t.Fatalf("inactive bob = %+v", b)
	}

	// A manager sees their reports and themselves; anyone else, only themselves.
	if m := report(f.boss, "2026-01-01", "2026-12-31"); len(m) != 3 {
		t.Fatalf("boss sees %d people, want ada, bob and boss", len(m))
	}
	if own := report(f.ada, "2026-01-01", "2026-12-31"); len(own) != 1 || own["ada"] == nil {
		t.Fatalf("ada sees %+v, want only herself", own)
	}

	_, err = f.TimeOffReport(ctx, f.admin, day(t, "2026-12-31"), day(t, "2026-01-01"))
	wantProblem(t, err, "validation")
}
