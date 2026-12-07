package clock

import (
	"testing"

	"github.com/google/uuid"
)

func TestStartDate(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject = false })
	ctx := t.Context()
	founders, err := f.SaveHoliday(ctx, f.admin, uuid.Nil, HolidayInput{Name: "Founders Day",
		Days: []HolidayDayInput{{Day: day(t, "2026-09-28")}, {Day: day(t, "2026-10-06")}}})
	if err != nil {
		t.Fatal(err)
	}
	setStart := func(d string) Person {
		t.Helper()
		in := PersonUpdate{Active: true, ManagerID: "boss"}
		if d != "" {
			start := day(t, d)
			in.StartDate = &start
		}
		p, err := f.UpdatePerson(ctx, f.admin, "ada", in)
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
	if ada := setStart("2026-10-01"); ada.StartDate == nil || ada.StartDate.String() != "2026-10-01" {
		t.Fatalf("ada's start date = %v", ada.StartDate)
	}
	sum := summary("ada")
	if before := holidayOn(t, sum, "2026-09-28"); before.Holiday != 0 || before.HolidayName != "Founders Day" {
		t.Fatalf("before her first day = %+v", before)
	}
	if sum.Holiday != 8 || holidayOn(t, sum, "2026-10-06").Holiday != 8 {
		t.Fatalf("ada's holiday hours = %v, want 8 from her first day", sum.Holiday)
	}
	if summary("bob").Holiday != 16 {
		t.Fatal("bob has no start date, so every holiday pays him")
	}

	// A pay period that ends before her first day expects no timesheet from her.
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
	setStart("2026-10-12")
	if ada, bob := chased(); ada || !bob {
		t.Fatalf("chased ada %v, bob %v; want only bob", ada, bob)
	}
	setStart("2026-10-01")
	if ada, _ := chased(); !ada {
		t.Fatal("a period with her first day in it expects her timesheet")
	}

	// Her settled timesheet holds only the holidays that pay her.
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

	// Cleared, every holiday pays her again.
	if ada := setStart(""); ada.StartDate != nil {
		t.Fatalf("ada's start date = %v, want none", ada.StartDate)
	}
	if sum := summary("ada"); sum.Holiday != 12 {
		t.Fatalf("ada's holiday hours = %v, want 12", sum.Holiday)
	}
}
