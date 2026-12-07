package clock

import (
	"testing"

	"github.com/google/uuid"
)

func TestTimeOffPaidSeparately(t *testing.T) {
	f := newFixture(t)
	f.settings(func(s *Settings) { s.RequireProject, s.ApproveTimeOff, s.HolidayPay = false, false, false })
	ctx := t.Context()
	leave, err := f.SaveTimeOffType(ctx, f.admin, uuid.Nil, TimeOffTypeInput{Name: "Extended leave", PaysAs: Separate})
	if err != nil || leave.PaysAs != Separate {
		t.Fatalf("leave = %+v, %v", leave, err)
	}
	_, err = f.SaveTimeOffType(ctx, f.admin, uuid.Nil, TimeOffTypeInput{Name: "Mystery", PaysAs: "unpaid"})
	wantProblem(t, err, "validation")

	record := func(who Actor, typeID uuid.UUID, d string, hours float64) {
		t.Helper()
		if _, err := f.RequestTimeOff(ctx, who, TimeOffInput{TypeID: typeID, From: day(t, d), To: day(t, d), Hours: hours}); err != nil {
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

	// It's tracked by day, and in neither PTO nor sick.
	record(f.ada, leave.ID, "2026-09-29", 8)
	record(f.ada, leave.ID, "2026-09-30", 8)
	sum := summary("ada")
	if sum.SeparateTimeOff != 16 || sum.Vacation != 0 || sum.Sick != 0 || sum.UnpaidTimeOff != 0 {
		t.Fatalf("ada = %v separate, %v vacation, %v sick, %v unpaid; want 16, 0, 0, 0",
			sum.SeparateTimeOff, sum.Vacation, sum.Sick, sum.UnpaidTimeOff)
	}
	if tue := holidayOn(t, sum, "2026-09-29"); tue.SeparateTimeOff != 8 {
		t.Fatalf("Tuesday = %+v", tue)
	}
	if off, err := f.TimeOff(ctx, f.ada, "", day(t, "2026-09-29"), day(t, "2026-09-29")); err != nil || len(off) != 1 || off[0].Kind != Separate {
		t.Fatalf("ada's time off = %+v, %v", off, err)
	}

	// Its pay is fixed once used, like any type's.
	_, err = f.SaveTimeOffType(ctx, f.admin, leave.ID, TimeOffTypeInput{Name: "Extended leave", PaysAs: Vacation})
	wantProblem(t, err, ErrTimeOffTypeUsed.Code)

	// Someone without time off pay takes it the same way: it isn't theirs to be paid.
	no := false
	if _, err := f.UpdatePerson(ctx, f.admin, "bob", PersonUpdate{Active: true, ManagerID: "boss", TimeOffPay: &no}); err != nil {
		t.Fatal(err)
	}
	record(f.bob, leave.ID, "2026-09-29", 8)
	if sum := summary("bob"); sum.SeparateTimeOff != 8 || sum.UnpaidTimeOff != 0 {
		t.Fatalf("bob = %v separate, %v unpaid; want 8, 0", sum.SeparateTimeOff, sum.UnpaidTimeOff)
	}

	// A period spent on it isn't one with nothing recorded.
	f.at("2026-10-12 09:00")
	exceptions, err := f.Exceptions(ctx, f.admin, day(t, "2026-09-28"))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range exceptions {
		if (e.PersonID == "ada" || e.PersonID == "bob") && e.Kind == ExceptionNoTime {
			t.Fatalf("%s's leave is time recorded", e.PersonID)
		}
	}
}
