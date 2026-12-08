package clock

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

// stint is one employment period; an empty last day is one still going.
func stint(t *testing.T, started, lastDay string) EmploymentPeriod {
	t.Helper()
	e := EmploymentPeriod{Started: day(t, started)}
	if lastDay != "" {
		d := day(t, lastDay)
		e.LastDay = &d
	}
	return e
}

// stints writes a person's employment as started..lastDay, comma-separated.
func stints(p Person) string {
	parts := []string{}
	for _, e := range p.Employment {
		last := ""
		if e.LastDay != nil {
			last = e.LastDay.String()
		}
		parts = append(parts, e.Started.String()+".."+last)
	}
	return strings.Join(parts, ",")
}

func TestEmployment(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ExpectedWeeklyHours = false, 40 })
	ctx := t.Context()
	founders, err := f.SaveHoliday(ctx, f.admin, uuid.Nil, HolidayInput{Name: "Founders Day",
		Days: []HolidayDayInput{{Day: day(t, "2026-09-28")}, {Day: day(t, "2026-10-06")}}})
	if err != nil {
		t.Fatal(err)
	}
	set := func(active bool, periods ...EmploymentPeriod) Person {
		t.Helper()
		p, err := f.UpdatePerson(ctx, f.admin, "ada", PersonUpdate{Active: active, ManagerID: "boss", Employment: periods})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	summary := func(who string) PeriodSummary {
		t.Helper()
		sum, err := f.Summary(ctx, f.admin, who, day(t, "2026-09-28"))
		if err != nil {
			t.Fatal(err)
		}
		return sum
	}

	// Holidays pay her from her first day, and are still named before it.
	if ada := set(true, stint(t, "2026-10-01", "")); stints(ada) != "2026-10-01.." {
		t.Fatalf("ada's employment = %s", stints(ada))
	}
	sum := summary("ada")
	if before := holidayOn(t, sum, "2026-09-28"); before.Holiday != 0 || before.HolidayName != "Founders Day" {
		t.Fatalf("before her first day = %+v", before)
	}
	if sum.Holiday != 8 || holidayOn(t, sum, "2026-10-06").Holiday != 8 {
		t.Fatalf("ada's holiday hours = %v, want 8 from her first day", sum.Holiday)
	}
	if summary("bob").Holiday != 16 {
		t.Fatal("bob has no employment set, so every holiday pays him")
	}

	// Back after a gap: given in any order, her stints come back earliest
	// first, and nothing between them pays her or is expected of her.
	ada := set(true, stint(t, "2026-10-07", ""), stint(t, "2025-01-06", "2026-09-29"))
	if stints(ada) != "2025-01-06..2026-09-29,2026-10-07.." {
		t.Fatalf("ada's employment = %s", stints(ada))
	}
	sum = summary("ada")
	if holidayOn(t, sum, "2026-09-28").Holiday != 8 || holidayOn(t, sum, "2026-10-06").Holiday != 0 {
		t.Fatalf("ada's holidays = %v, want only Sept 28's, before she left", sum.Holiday)
	}
	// Five weekdays employed at 8 h, less Sept 28's holiday.
	if sum.ExpectedHours != 32 {
		t.Fatalf("ada expects %v, want 32", sum.ExpectedHours)
	}

	// Inactive, the stints she had still pay her holidays; one still going
	// doesn't, as it would pay her on and on.
	set(false, stint(t, "2025-01-06", "2026-10-06"))
	if sum := summary("ada"); sum.Holiday != 16 || sum.ExpectedHours != 0 {
		t.Fatalf("inactive ada inside her stint: holiday %v, expected %v; want 16, 0", sum.Holiday, sum.ExpectedHours)
	}
	set(false, stint(t, "2025-01-06", ""))
	if sum := summary("ada"); sum.Holiday != 0 {
		t.Fatalf("inactive ada with a stint still going is paid %v", sum.Holiday)
	}

	// A pay period she wasn't employed in expects no timesheet from her.
	f.at("2026-10-12 09:00")
	chased := func() (ada, bob bool) {
		t.Helper()
		list, err := f.Exceptions(ctx, f.admin, day(t, "2026-09-28"))
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range list {
			if e.Kind == ExceptionNoTime || e.Kind == ExceptionNotSubmitted {
				ada, bob = ada || e.PersonID == "ada", bob || e.PersonID == "bob"
			}
		}
		return ada, bob
	}
	set(true, stint(t, "2026-10-12", ""))
	if ada, bob := chased(); ada || !bob {
		t.Fatalf("before she started: chased ada %v, bob %v; want only bob", ada, bob)
	}
	set(true, stint(t, "2025-01-06", "2026-09-25"), stint(t, "2026-10-12", ""))
	if ada, _ := chased(); ada {
		t.Fatal("a period between her stints expects nothing from her")
	}
	set(true, stint(t, "2025-01-06", "2026-09-29"))
	if ada, _ := chased(); !ada {
		t.Fatal("a period with her last day in it expects her timesheet")
	}

	// Her settled timesheet holds only the holidays that pay her, inactive
	// or not.
	set(true, stint(t, "2026-10-01", ""))
	f.work(f.ada, "2026-10-01 09:00", "2026-10-01 17:00")
	if _, err := f.Submit(ctx, f.ada, "", day(t, "2026-10-01")); err != nil {
		t.Fatal(err)
	}
	change := func(sept28, oct6 float64) error {
		_, err := f.SaveHoliday(ctx, f.admin, founders.ID, HolidayInput{Name: "Founders Day",
			Days: []HolidayDayInput{{Day: day(t, "2026-09-28"), Hours: sept28}, {Day: day(t, "2026-10-06"), Hours: oct6}}})
		return err
	}
	if err := change(4, 8); err != nil {
		t.Fatalf("a day before her first doesn't pay her, so it's free to change: %v", err)
	}
	wantProblem(t, change(4, 4), ErrLocked.Code)
	set(false, stint(t, "2026-10-01", "2026-10-09"))
	wantProblem(t, change(4, 4), ErrLocked.Code)
	set(false, stint(t, "2026-10-01", ""))
	if err := change(4, 4); err != nil {
		t.Fatalf("inactive with a stint still going, the day doesn't pay her: %v", err)
	}

	// Cleared, every holiday pays her again while she's active.
	if ada := set(true); len(ada.Employment) != 0 {
		t.Fatalf("ada's employment = %s, want none", stints(ada))
	}
	if sum := summary("ada"); sum.Holiday != 8 {
		t.Fatalf("ada's holiday hours = %v, want 4 + 4", sum.Holiday)
	}

	// Stints can't end before they start, overlap, follow one still going,
	// or leave out when they started.
	for _, bad := range [][]EmploymentPeriod{
		{stint(t, "2026-10-01", "2026-09-01")},
		{stint(t, "2025-01-01", "2025-06-30"), stint(t, "2025-06-30", "")},
		{stint(t, "2025-01-01", ""), stint(t, "2026-01-01", "")},
		{{}},
	} {
		_, err := f.UpdatePerson(ctx, f.admin, "ada", PersonUpdate{Active: true, ManagerID: "boss", Employment: bad})
		wantProblem(t, err, "validation")
	}
}
