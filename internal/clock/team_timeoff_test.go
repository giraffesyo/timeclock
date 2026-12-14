package clock

import (
	"slices"
	"testing"

	"github.com/parallelworks/foundation/problem"

	"github.com/giraffesyo/timeclock/host"
)

func TestTeamTimeOff(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	// Cy reports to Ada, indirectly to Boss, but not to Bob.
	person := host.Person{ID: "cy@example.com", Name: "Cy Young", Email: "cy@example.com", ManagerID: f.ada.ID}
	cy, err := f.Sync(ctx, person)
	if err != nil {
		t.Fatal(err)
	}
	from, to := day(t, "2026-09-29"), day(t, "2026-10-01")
	record := func(who Actor, d Date, kind string, hours float64) TimeOff {
		t.Helper()
		list, err := f.RequestTimeOff(ctx, who, TimeOffInput{Kind: kind, From: d, To: d, Hours: hours})
		if err != nil {
			t.Fatal(err)
		}
		return list[0]
	}
	f.settings(func(s *Settings) { s.ApproveTimeOff = false })
	record(cy, from.AddDays(-1), Vacation, 8)
	record(cy, to.AddDays(1), Vacation, 8)
	record(cy, from, Sick, 2.25)
	record(cy, from, Vacation, 1.5)
	record(cy, to, Vacation, 10)
	f.settings(func(s *Settings) { s.ApproveTimeOff = true })
	record(cy, from.AddDays(1), Sick, 4)
	approved := record(cy, to, Sick, 2)
	if _, err := f.DecideTimeOff(ctx, f.ada, approved.ID, true, ""); err != nil {
		t.Fatal(err)
	}
	rejected := record(cy, from.AddDays(1), Vacation, 2)
	if _, err := f.DecideTimeOff(ctx, f.ada, rejected.ID, false, ""); err != nil {
		t.Fatal(err)
	}

	list := func(who Actor) []TeamTimeOff {
		t.Helper()
		got, err := f.TeamTimeOff(ctx, who, from, to)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	public := list(f.bob)
	if len(public) != 2 || public[0].PersonID == "" || public[0].PersonID == cy.ID {
		t.Fatalf("Bob's calendar = %+v, want two days with an opaque person key", public)
	}
	key := public[0].PersonID
	if !slices.Equal(public, []TeamTimeOff{
		{key, cy.Name, from, "", 3.75, StatusApproved},
		{key, cy.Name, to, "", 8, StatusApproved},
	}) {
		t.Fatalf("Bob sees %+v, want only Cy's partial and full days", public)
	}
	want := []TeamTimeOff{
		{key, cy.Name, from, "Sick", 2.25, StatusApproved},
		{key, cy.Name, from, "Vacation", 1.5, StatusApproved},
		{key, cy.Name, from.AddDays(1), "Sick", 4, StatusPending},
		{key, cy.Name, to, "Sick", 2, StatusApproved},
		{key, cy.Name, to, "Vacation", 10, StatusApproved},
	}
	for _, who := range []Actor{cy, f.ada, f.boss, f.admin} {
		if got := list(who); !slices.Equal(got, want) {
			t.Errorf("%s sees %+v, want %+v", who.ID, got, want)
		}
	}

	// The same directory ID in another workspace gets a different key.
	ws, err := f.EnsureWorkspace(ctx, "other")
	if err != nil {
		t.Fatal(err)
	}
	other := f.In(ws.ID)
	cy2, err := other.Sync(ctx, person)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.RequestTimeOff(ctx, cy2, TimeOffInput{Kind: Sick, From: from, To: from, Hours: 1}); err != nil {
		t.Fatal(err)
	}
	if got, err := other.TeamTimeOff(ctx, cy2, from, to); err != nil || len(got) != 1 || got[0].PersonID == key || got[0].Hours != 1 {
		t.Errorf("other workspace = %+v, %v", got, err)
	}

	inactive, err := f.UpdatePerson(ctx, f.admin, cy.ID, PersonUpdate{Active: false})
	if err != nil {
		t.Fatal(err)
	}
	if got := list(f.admin); len(got) != 0 {
		t.Errorf("inactive person still on calendar: %+v", got)
	}
	if _, err := f.TeamTimeOff(ctx, Actor{Person: inactive}, from, to); !problem.Denied(err) {
		t.Errorf("inactive caller: %v, want access denied", err)
	}

	// A directory can supply an email or ID instead of a display name.
	f.settings(func(s *Settings) { s.ApproveTimeOff = false })
	for _, p := range []host.Person{
		{ID: "first", Name: "first@example.com", Email: "first@example.com"},
		{ID: "second", Name: "second", Email: "second@example.com"},
	} {
		who, err := f.Sync(ctx, p)
		if err != nil {
			t.Fatal(err)
		}
		record(who, from, Sick, 8)
	}
	if got := list(f.bob); len(got) != 2 || got[0].PersonName != "" || got[1].PersonName != "" || got[0].PersonID == got[1].PersonID {
		t.Errorf("directory fallback names: %+v, want two distinct people without names", got)
	}
}
