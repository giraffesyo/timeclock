package clock

import (
	"testing"

	"github.com/google/uuid"
)

func TestTimeOffPayIsASetting(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ApproveTimeOff = false, false })
	ctx := t.Context()
	no, yes := false, true
	record := func(who Actor, kind, d string, hours float64) {
		t.Helper()
		if _, err := f.RequestTimeOff(ctx, who, TimeOffInput{Kind: kind, From: day(t, d), To: day(t, d), Hours: hours}); err != nil {
			t.Fatal(err)
		}
	}
	summary := func(who string) PeriodSummary {
		t.Helper()
		sum, err := f.Summary(ctx, f.admin, who, day(t, "2026-09-28"))
		if err != nil {
			t.Fatal(err)
		}
		return sum
	}
	if _, err := f.SaveHoliday(ctx, f.admin, uuid.Nil, HolidayInput{Name: "Founders Day", Days: []HolidayDayInput{{Day: day(t, "2026-10-01")}}}); err != nil {
		t.Fatal(err)
	}
	record(f.ada, Vacation, "2026-09-29", 8)
	record(f.ada, Sick, "2026-09-30", 4)

	// Paid by default.
	if sum := summary("ada"); sum.Vacation != 8 || sum.Sick != 4 || sum.UnpaidTimeOff != 0 {
		t.Fatalf("by default ada = %v vacation, %v sick, %v unpaid; want 8, 4, 0", sum.Vacation, sum.Sick, sum.UnpaidTimeOff)
	}

	// Without it, her time off is still counted, apart from what's paid, and
	// her holiday pay is its own setting.
	ada, err := f.UpdatePerson(ctx, f.admin, "ada", PersonUpdate{Active: true, ManagerID: "boss", TimeOffPay: &no})
	if err != nil || ada.TimeOffPay || ada.TimeOffPayOverride == nil || *ada.TimeOffPayOverride || !ada.HolidayPay {
		t.Fatalf("ada = %+v, %v", ada, err)
	}
	sum := summary("ada")
	if sum.Vacation != 0 || sum.Sick != 0 || sum.UnpaidTimeOff != 12 || sum.Holiday != 8 {
		t.Fatalf("unpaid ada = %v vacation, %v sick, %v unpaid, %v holiday; want 0, 0, 12, 8",
			sum.Vacation, sum.Sick, sum.UnpaidTimeOff, sum.Holiday)
	}
	if tue := holidayOn(t, sum, "2026-09-29"); tue.Vacation != 0 || tue.UnpaidTimeOff != 8 {
		t.Fatalf("Tuesday = %+v", tue)
	}
	if sum := summary("bob"); sum.Person.TimeOffPay != true {
		t.Fatal("ada's choice applies to her alone")
	}

	// Turned off for the workspace, only those who chose it are paid.
	f.settings(func(s *Settings) { s.TimeOffPay = false })
	record(f.bob, Sick, "2026-09-30", 2)
	if sum := summary("bob"); sum.Sick != 0 || sum.UnpaidTimeOff != 2 {
		t.Fatalf("with the workspace off, bob = %v sick, %v unpaid; want 0, 2", sum.Sick, sum.UnpaidTimeOff)
	}
	if _, err := f.UpdatePerson(ctx, f.admin, "bob", PersonUpdate{Active: true, ManagerID: "boss", TimeOffPay: &yes}); err != nil {
		t.Fatal(err)
	}
	if sum := summary("bob"); sum.Sick != 2 || sum.UnpaidTimeOff != 0 {
		t.Fatalf("bob's own choice pays him: %v sick, %v unpaid", sum.Sick, sum.UnpaidTimeOff)
	}

	// A period spent on unpaid time off isn't one with nothing recorded.
	f.settings(func(s *Settings) { s.HolidayPay = false })
	f.at("2026-10-12 09:00")
	exceptions, err := f.Exceptions(ctx, f.admin, day(t, "2026-09-28"))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range exceptions {
		if e.PersonID == "ada" && e.Kind == ExceptionNoTime {
			t.Fatal("ada's unpaid time off is time recorded")
		}
	}
}
