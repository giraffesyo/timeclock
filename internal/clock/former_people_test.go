package clock

import (
	"testing"

	"github.com/giraffesyo/timeclock/internal/toggl"
)

func TestAddFormerPerson(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	start := day(t, "2022-03-01")
	in := FormerPersonInput{Name: " Cleo Former ", Email: " Cleo@Example.com ", StartDate: &start}

	_, err := f.AddFormerPerson(ctx, f.boss, in)
	wantProblem(t, err, "forbidden")
	_, err = f.AddFormerPerson(ctx, f.admin, FormerPersonInput{Name: "No email", Email: "nobody"})
	wantProblem(t, err, "validation")

	cleo, err := f.AddFormerPerson(ctx, f.admin, in)
	if err != nil {
		t.Fatal(err)
	}
	if cleo.ID != "cleo@example.com" || cleo.Email != "cleo@example.com" || cleo.Name != "Cleo Former" || cleo.Active ||
		cleo.StartDate == nil || cleo.StartDate.String() != "2022-03-01" {
		t.Fatalf("cleo = %+v", cleo)
	}
	// Not twice, and not with someone's email.
	_, err = f.AddFormerPerson(ctx, f.admin, in)
	wantProblem(t, err, ErrPersonExists.Code)
	_, err = f.AddFormerPerson(ctx, f.admin, FormerPersonInput{Name: "Ada again", Email: "ADA@example.com"})
	wantProblem(t, err, ErrPersonExists.Code)

	// Listed in People, and left out of Team.
	people, err := f.People(ctx, f.admin)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, p := range people {
		found = found || p.ID == cleo.ID
	}
	if !found {
		t.Fatal("cleo isn't in People")
	}
	team, err := f.Team(ctx, f.admin, day(t, "2026-09-28"))
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range team {
		if m.Person.ID == cleo.ID {
			t.Fatal("a former employee isn't on Team")
		}
	}
}

func TestTogglImportsDeactivatedUsersOnly(t *testing.T) {
	f, b, fake := togglFixture(t)
	ctx := t.Context()
	cleo, err := f.AddFormerPerson(ctx, f.admin, FormerPersonInput{Name: "Cleo", Email: "cleo@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	// Suggested by email: a deactivated user to someone no longer active.
	preview, err := b.Preview(ctx, f.Service, f.admin, "private-api-token", 42)
	if err != nil {
		t.Fatal(err)
	}
	suggested := map[int64]TogglMapping{}
	for _, m := range preview.Suggested {
		suggested[m.UserID] = m
	}
	if m := suggested[3]; m.PersonID != cleo.ID || !m.HistoryOnly {
		t.Fatalf("cleo's suggestion = %+v", suggested)
	}
	// Someone no longer active matches only a deactivated Toggl user.
	err = b.Configure(ctx, f.Service, f.admin, TogglSetup{Token: "private-api-token", WorkspaceID: 42, From: "2026-09-01",
		People: []TogglMapping{{PersonID: cleo.ID, UserID: 2}}})
	wantProblem(t, err, "validation")

	end := f.time("2026-09-15 17:00")
	project := int64(11)
	fake.entries[301] = toggl.Entry{ID: 301, WorkspaceID: 42, UserID: 3, ProjectID: &project, Start: f.time("2026-09-15 09:00"), Stop: &end, Duration: 8 * 3600, Description: "Last project"}
	if err := b.Configure(ctx, f.Service, f.admin, TogglSetup{Token: "private-api-token", WorkspaceID: 42, From: "2026-09-01",
		People: []TogglMapping{{PersonID: f.ada.ID, UserID: 1}, {PersonID: cleo.ID, UserID: 3}}}); err != nil {
		t.Fatal(err)
	}
	status, err := b.Status(ctx, f.Service, f.admin)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range status.People {
		if m.HistoryOnly != (m.PersonID == cleo.ID) {
			t.Fatalf("matches = %+v", status.People)
		}
	}

	// Cleo's history comes in, though she's no longer active.
	requireSync(t, f, b)
	imported, err := f.Entries(ctx, f.admin, cleo.ID, day(t, "2026-09-15"), day(t, "2026-09-15"))
	if err != nil || len(imported) != 1 || imported[0].Note != "Last project" || imported[0].Source != "toggl" {
		t.Fatalf("cleo's time = %+v, %v", imported, err)
	}

	// Nothing is ever sent for her: not a change, nor a deletion, nor new time.
	e := imported[0]
	if _, err := f.UpdateEntry(ctx, f.admin, e.ID, EntryInput{PersonID: cleo.ID, StartedAt: e.StartedAt, EndedAt: e.EndedAt, ProjectID: e.ProjectID, Note: "Edited here"}); err != nil {
		t.Fatal(err)
	}
	added := f.time("2026-09-16 13:00")
	if _, err := f.CreateEntry(ctx, f.admin, EntryInput{PersonID: cleo.ID, StartedAt: f.time("2026-09-16 09:00"), EndedAt: &added}); err != nil {
		t.Fatal(err)
	}
	requireSync(t, f, b)
	if err := f.DeleteEntry(ctx, f.admin, e.ID); err != nil {
		t.Fatal(err)
	}
	requireSync(t, f, b)
	if fake.posts != 0 || fake.puts != 0 || fake.deletes != 0 || fake.entries[301].Description != "Last project" {
		t.Fatalf("sent to Toggl for cleo: %d posts, %d puts, %d deletes, %+v", fake.posts, fake.puts, fake.deletes, fake.entries[301])
	}
	if status, err := b.Status(ctx, f.Service, f.admin); err != nil || len(status.Issues) != 0 {
		t.Fatalf("issues = %+v, %v", status.Issues, err)
	}

	// Ada, still active in Toggl, syncs both ways as before.
	seedToggl(f, fake)
	requireSync(t, f, b)
	ada := togglEntries(t, f)
	if len(ada) != 1 {
		t.Fatalf("ada's time = %+v", ada)
	}
	if _, err := f.UpdateEntry(ctx, f.ada, ada[0].ID, EntryInput{StartedAt: ada[0].StartedAt, EndedAt: ada[0].EndedAt, ProjectID: ada[0].ProjectID, Note: "Ada's edit"}); err != nil {
		t.Fatal(err)
	}
	requireSync(t, f, b)
	if fake.puts != 1 || fake.entries[101].Description != "Ada's edit" {
		t.Fatalf("ada's edit wasn't sent: %d puts", fake.puts)
	}
}
