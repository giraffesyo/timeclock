package clock

import (
	"slices"
	"testing"
	"time"

	"github.com/parallelworks/foundation/problem"

	"github.com/giraffesyo/timeclock/host"
)

// A manager sees, changes and decides the time of everyone below them,
// however far down, as a person's own manager does.
func TestManagersSeeTheirWholeTree(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ApproveTimeOff = false, true })
	ctx := t.Context()
	sync := func(p host.Person) Actor {
		t.Helper()
		a, err := f.Sync(ctx, p)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	// boss → ada → cy → dee, with eve outside it and a loop in the directory.
	cy := sync(host.Person{ID: "cy", Name: "Cy Young", Email: "cy@example.com", ManagerID: "ada"})
	dee := sync(host.Person{ID: "dee", Name: "Dee Dee", Email: "dee@example.com", ManagerID: "cy"})
	eve := sync(host.Person{ID: "eve", Name: "Eve Out", Email: "eve@example.com"})
	sync(host.Person{ID: "lo1", Name: "Lo One", Email: "lo1@example.com", ManagerID: "lo2"})
	lo2 := sync(host.Person{ID: "lo2", Name: "Lo Two", Email: "lo2@example.com", ManagerID: "lo1"})

	ids := func(a Actor) []string {
		t.Helper()
		people, err := f.People(ctx, a)
		if err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, p := range people {
			out = append(out, p.ID)
		}
		slices.Sort(out)
		return out
	}
	for _, c := range []struct {
		who  Actor
		want []string
	}{
		{f.boss, []string{"ada", "bob", "boss", "cy", "dee"}},
		{f.ada, []string{"ada", "cy", "dee"}},
		{cy, []string{"cy", "dee"}},
		{dee, []string{"dee"}},
		{eve, []string{"eve"}},
		{lo2, []string{"lo1", "lo2"}},
	} {
		if got := ids(c.who); !slices.Equal(got, c.want) {
			t.Errorf("%s sees %v, want %v", c.who.ID, got, c.want)
		}
	}

	// Dee's time, seen from above.
	f.work(dee, "2026-09-29 09:00", "2026-09-29 17:00")
	off, err := f.RequestTimeOff(ctx, dee, TimeOffInput{Kind: "vacation", From: day(t, "2026-10-06"), To: day(t, "2026-10-06"), Hours: 8})
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range []Actor{f.boss, f.ada, cy} {
		if sum, err := f.Summary(ctx, a, "dee", day(t, "2026-09-29")); err != nil || sum.Regular != 8 {
			t.Errorf("%s reading dee's timesheet: %v, %v", a.ID, sum.Regular, err)
		}
		if es, err := f.Entries(ctx, a, "dee", day(t, "2026-09-29"), day(t, "2026-09-29")); err != nil || len(es) != 1 {
			t.Errorf("%s reading dee's entries: %d, %v", a.ID, len(es), err)
		}
		if list, err := f.TimeOff(ctx, a, "dee", day(t, "2026-10-01"), day(t, "2026-10-31")); err != nil || len(list) != 1 {
			t.Errorf("%s reading dee's time off: %d, %v", a.ID, len(list), err)
		}
	}
	// Not across, nor up, nor into the tree from outside it.
	for _, c := range []struct {
		who  Actor
		whom string
	}{{f.ada, "bob"}, {f.ada, "boss"}, {dee, "cy"}, {eve, "dee"}, {eve, "lo1"}} {
		_, err := f.Summary(ctx, c.who, c.whom, day(t, "2026-09-29"))
		wantProblem(t, err, "not_found")
	}

	// Every report and list a manager reads reaches down the tree.
	project, err := f.ProjectReport(ctx, f.boss, day(t, "2026-09-28"), day(t, "2026-10-11"))
	if err != nil || !slices.ContainsFunc(project, func(h ProjectHours) bool { return h.PersonID == "dee" && h.Hours == 8 }) {
		t.Errorf("boss's project report = %+v, %v", project, err)
	}
	report, err := f.TimeOffReport(ctx, f.boss, day(t, "2026-01-01"), day(t, "2026-12-31"))
	if err != nil || !slices.ContainsFunc(report, func(r TimeOffTotals) bool { return r.PersonID == "dee" && r.Pending == 8 }) {
		t.Errorf("boss's time off report = %+v, %v", report, err)
	}
	team, err := f.Team(ctx, f.boss, day(t, "2026-09-29"))
	if err != nil || !slices.ContainsFunc(team, func(s PeriodSummary) bool { return s.Person.ID == "dee" }) {
		t.Errorf("dee isn't on boss's Team: %v", err)
	}
	activity, err := f.Activity(ctx, f.boss)
	if err != nil || !slices.ContainsFunc(activity, func(a Activity) bool { return a.Person.ID == "dee" }) {
		t.Errorf("dee isn't in boss's activity: %v", err)
	}
	hours, err := f.HoursByDayAndProject(ctx, f.boss, day(t, "2026-09-29"), day(t, "2026-09-29"), false)
	var total float64
	for _, h := range hours {
		total += h.Hours
	}
	if err != nil || total != 8 {
		t.Errorf("boss's overview for Sep 29 = %v h, %v; want dee's 8", total, err)
	}

	// Any manager above dee, however far up, changes and decides dee's time,
	// as cy, dee's own manager, does.
	for i, a := range []Actor{f.boss, f.ada, cy} {
		start := f.time("2026-09-30 09:00").Add(time.Duration(i) * time.Hour)
		end := start.Add(time.Hour)
		if _, err := f.CreateEntry(ctx, a, EntryInput{PersonID: "dee", StartedAt: start, EndedAt: &end}); err != nil {
			t.Errorf("%s recording dee's time: %v", a.ID, err)
		}
		pending, err := f.PendingTimeOff(ctx, a)
		if err != nil || !slices.ContainsFunc(pending, func(o TimeOff) bool { return o.PersonID == "dee" }) {
			t.Errorf("dee's time off doesn't wait for %s: %v", a.ID, err)
		}
	}
	if _, err := f.RequestTimeOff(ctx, f.boss, TimeOffInput{PersonID: "dee", Kind: "vacation", From: day(t, "2026-10-07"), To: day(t, "2026-10-07"), Hours: 8}); err != nil {
		t.Errorf("boss recording dee's time off: %v", err)
	}
	if _, err := f.DecideTimeOff(ctx, f.boss, off[0].ID, true, ""); err != nil {
		t.Errorf("boss deciding dee's time off: %v", err)
	}
	f.at("2026-10-12 09:00")
	sum, err := f.Submit(ctx, f.ada, "dee", day(t, "2026-09-29"))
	if err != nil {
		t.Fatalf("ada submitting dee's timesheet: %v", err)
	}
	if _, err := f.Decide(ctx, f.boss, sum.Timesheet.ID, true, ""); err != nil {
		t.Errorf("boss approving dee's timesheet: %v", err)
	}
	if _, err := f.Reopen(ctx, f.ada, sum.Timesheet.ID, "Fix it"); err != nil {
		t.Errorf("ada sending back dee's timesheet: %v", err)
	}

	// Still not from outside the tree, nor up it, and nobody approves their own.
	if _, err := f.Submit(ctx, dee, "", day(t, "2026-09-29")); err != nil {
		t.Fatal(err)
	}
	sheet, err := f.Summary(ctx, dee, "", day(t, "2026-09-29"))
	if err != nil {
		t.Fatal(err)
	}
	end := f.time("2026-10-01 10:00")
	_, err = f.CreateEntry(ctx, eve, EntryInput{PersonID: "dee", StartedAt: f.time("2026-10-01 09:00"), EndedAt: &end})
	wantProblem(t, err, "not_found")
	_, err = f.Decide(ctx, eve, sheet.Timesheet.ID, true, "")
	wantProblem(t, err, "not_found")
	_, err = f.CreateEntry(ctx, dee, EntryInput{PersonID: "cy", StartedAt: f.time("2026-10-01 09:00"), EndedAt: &end})
	wantProblem(t, err, "not_found")
	if _, err := f.Decide(ctx, dee, sheet.Timesheet.ID, true, ""); !problem.Denied(err) {
		t.Errorf("dee approving their own timesheet: %v", err)
	}
	if pending, err := f.PendingTimeOff(ctx, eve); err != nil || len(pending) != 0 {
		t.Errorf("eve's pending time off = %+v, %v", pending, err)
	}
}
