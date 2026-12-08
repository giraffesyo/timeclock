package clock

import (
	"testing"

	"github.com/google/uuid"
)

func TestExpectedHours(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ApproveTimeOff = false, false })
	ctx := t.Context()
	summary := func(who string) PeriodSummary {
		t.Helper()
		sum, err := f.Summary(ctx, f.admin, who, day(t, "2026-09-28"))
		if err != nil {
			t.Fatal(err)
		}
		return sum
	}
	update := func(who string, in PersonUpdate) {
		t.Helper()
		in.Active = true
		if who != "boss" {
			in.ManagerID = "boss"
		}
		if _, err := f.UpdatePerson(ctx, f.admin, who, in); err != nil {
			t.Fatal(err)
		}
	}
	record := func(kind, d string, hours float64) {
		t.Helper()
		if _, err := f.RequestTimeOff(ctx, f.ada, TimeOffInput{Kind: kind, From: day(t, d), To: day(t, d), Hours: hours}); err != nil {
			t.Fatal(err)
		}
	}

	// Off until an admin sets it.
	if sum := summary("ada"); sum.ExpectedHours != 0 || sum.ShortHours != 0 {
		t.Fatalf("by default ada expects %v, short %v", sum.ExpectedHours, sum.ShortHours)
	}
	_, err := f.SaveHoliday(ctx, f.admin, uuid.Nil, HolidayInput{Name: "Founders Day",
		Days: []HolidayDayInput{{Day: day(t, "2026-10-05")}, {Day: day(t, "2026-10-09"), Hours: 4}}})
	if err != nil {
		t.Fatal(err)
	}
	f.settings(func(s *Settings) { s.ExpectedWeeklyHours = 40 })
	bad := -1.0
	_, err = f.UpdatePerson(ctx, f.admin, "bob", PersonUpdate{Active: true, ManagerID: "boss", ExpectedWeeklyHours: &bad})
	wantProblem(t, err, "validation")

	// Ten weekdays at 8 h, less a holiday and a half day: 68 h, paid holidays or not.
	f.work(f.ada, "2026-09-28 09:00", "2026-09-28 17:00")
	f.work(f.ada, "2026-09-29 09:00", "2026-09-29 17:00")
	record(Vacation, "2026-09-30", 8)
	record(Sick, "2026-10-01", 4)
	f.settings(func(s *Settings) { s.ApproveTimeOff = true })
	record(Vacation, "2026-10-02", 8)
	sum := summary("ada")
	if sum.ExpectedHours != 68 || sum.ShortHours != 0 {
		t.Fatalf("during the period ada expects %v, short %v; want 68 and none yet", sum.ExpectedHours, sum.ShortHours)
	}
	no := false
	update("ada", PersonUpdate{HolidayPay: &no})
	if sum := summary("ada"); sum.ExpectedHours != 68 {
		t.Fatalf("without holiday pay ada expects %v, want 68", sum.ExpectedHours)
	}

	// Once it ends: worked, time off and pending time off count; holidays don't.
	f.at("2026-10-12 09:00")
	if sum := summary("ada"); sum.ShortHours != 32 {
		t.Fatalf("ada is short %v, want 68 - 16 worked - 12 off - 8 pending = 32", sum.ShortHours)
	}

	// From when they started, and someone's own hours.
	since := []EmploymentPeriod{stint(t, "2026-10-07", "")}
	update("bob", PersonUpdate{Employment: since})
	if sum := summary("bob"); sum.ExpectedHours != 20 || sum.ShortHours != 20 {
		t.Fatalf("bob from Oct 7 expects %v, short %v; want 8 + 8 + 4", sum.ExpectedHours, sum.ShortHours)
	}
	half, none := 20.0, 0.0
	update("boss", PersonUpdate{ExpectedWeeklyHours: &half})
	if sum := summary("boss"); sum.ExpectedHours != 32 {
		t.Fatalf("boss at 20 h a week expects %v, want 10 days at 4 h less the holidays' 4 + 0", sum.ExpectedHours)
	}
	update("boss", PersonUpdate{ExpectedWeeklyHours: &none})
	if sum := summary("boss"); sum.ExpectedHours != 0 || sum.ShortHours != 0 {
		t.Fatalf("boss expecting none expects %v, short %v", sum.ExpectedHours, sum.ShortHours)
	}

	exceptions := func() map[string][]Exception {
		t.Helper()
		list, err := f.Exceptions(ctx, f.admin, day(t, "2026-09-28"))
		if err != nil {
			t.Fatal(err)
		}
		out := map[string][]Exception{}
		for _, e := range list {
			if e.Kind == ExceptionShortHours || e.Kind == ExceptionNoTime {
				out[e.PersonID] = append(out[e.PersonID], e)
			}
		}
		return out
	}
	got := exceptions()
	if a := got["ada"]; len(a) != 1 || a[0].Kind != ExceptionShortHours || a[0].Hours != 32 {
		t.Fatalf("ada's exceptions = %+v", a)
	}
	// Holiday pay isn't time accounted for, so bob, paid only for the half day, is 20 h short.
	if b := got["bob"]; len(b) != 1 || b[0].Kind != ExceptionShortHours || b[0].Hours != 20 {
		t.Fatalf("bob's exceptions = %+v", b)
	}
	if len(got["boss"]) != 0 {
		t.Fatalf("boss expects none: %+v", got["boss"])
	}
	// With nothing in the period at all, "no time" says it already.
	update("bob", PersonUpdate{Employment: since, HolidayPay: &no})
	if b := exceptions()["bob"]; len(b) != 1 || b[0].Kind != ExceptionNoTime {
		t.Fatalf("bob with nothing recorded = %+v", b)
	}
	// Someone who tracks time for reports only is still expected to account for it.
	update("bob", PersonUpdate{Employment: since, HolidayPay: &no, SubmitsTimesheets: &no})
	if b := exceptions()["bob"]; len(b) != 1 || b[0].Kind != ExceptionShortHours || b[0].Hours != 20 {
		t.Fatalf("reports-only bob's exceptions = %+v", b)
	}

	// Within half an hour isn't short.
	f.work(f.ada, "2026-10-06 09:00", "2026-10-06 17:00")
	f.work(f.ada, "2026-10-07 09:00", "2026-10-07 17:00")
	f.work(f.ada, "2026-10-08 09:00", "2026-10-08 17:00")
	f.work(f.ada, "2026-10-09 09:00", "2026-10-09 16:36")
	if sum := summary("ada"); sum.ShortHours != 0 {
		t.Fatalf("0.4 h short is within tolerance, got %v", sum.ShortHours)
	}
}
