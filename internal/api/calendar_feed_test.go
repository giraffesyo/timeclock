package api

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/giraffesyo/timeclock/internal/clock"
	"github.com/giraffesyo/timeclock/internal/ical"
)

func TestAbsenceEventsAtTheirTimes(t *testing.T) {
	zone := time.FixedZone("CST", -6*3600)
	vacation := uuid.New()
	day := func(n int) clock.Date { return clock.NewDate(2026, time.December, 14).AddDays(n) }
	at := func(n, hour, minute int) time.Time {
		return time.Date(2026, time.December, 14+n, hour, minute, 0, 0, zone)
	}
	mine := func(n int, hours float64, start, end time.Time) clock.Absence {
		return clock.Absence{PersonID: "ada", PersonName: "Ada", TypeID: vacation, TypeName: "Vacation", Day: day(n), Hours: hours, Start: start, End: end}
	}
	sams := func(n int, hours float64, start, end time.Time) clock.Absence {
		return clock.Absence{PersonID: "sam", PersonName: "Sam", TypeID: uuid.New(), TypeName: "Sick", Day: day(n), Hours: hours, Start: start, End: end}
	}
	events := absenceEvents([]clock.Absence{
		// Ada: an afternoon, a whole day, nine hours that make a whole day, an
		// 8-hour day at its times, and two hours given without a time.
		mine(0, 4, at(0, 13, 0), at(0, 17, 0)),
		mine(1, 8, time.Time{}, time.Time{}),
		mine(2, 9, at(2, 8, 0), at(2, 17, 0)),
		mine(3, 8, at(3, 9, 0), at(3, 17, 0)),
		mine(4, 2, time.Time{}, time.Time{}),
		// Sam: two overlapping stretches of one morning, and a day with one
		// stretch and hours without a time.
		sams(0, 2, at(0, 9, 0), at(0, 11, 0)),
		sams(0, 2, at(0, 10, 0), at(0, 12, 0)),
		sams(1, 2, at(1, 9, 0), at(1, 11, 0)),
		sams(1, 3, time.Time{}, time.Time{}),
	}, "ada")

	type want struct {
		summary    string
		start, end time.Time
		timed      bool
	}
	wants := []want{
		{"Vacation", at(0, 13, 0), at(0, 17, 0), true},
		{"Vacation", at(3, 9, 0), at(3, 17, 0), true},
		{"Vacation", day(1).Time(), day(2).Time(), false},
		{"Vacation (2h)", day(4).Time(), day(4).Time(), false},
		{"Sam out", at(0, 9, 0), at(0, 12, 0), true},
		{"Sam out (5h)", day(1).Time(), day(1).Time(), false},
	}
	if len(events) != len(wants) {
		t.Fatalf("got %d events, want %d: %+v", len(events), len(wants), events)
	}
	uids := map[string]bool{}
	for i, w := range wants {
		e := events[i]
		if e.Summary != w.summary || !e.Start.Equal(w.start) || !e.End.Equal(w.end) || e.Timed != w.timed {
			t.Errorf("event %d: got %q %v–%v timed %v, want %q %v–%v timed %v", i, e.Summary, e.Start, e.End, e.Timed, w.summary, w.start, w.end, w.timed)
		}
		if uids[e.UID] {
			t.Errorf("event %d repeats UID %s", i, e.UID)
		}
		uids[e.UID] = true
	}
}

func TestMergedWindows(t *testing.T) {
	h := func(hour int) time.Time { return time.Date(2026, 1, 1, hour, 0, 0, 0, time.UTC) }
	got := merged([]window{{h(14), h(15)}, {h(9), h(11)}, {h(11), h(12)}, {h(10), h(11)}})
	want := []window{{h(9), h(12)}, {h(14), h(15)}}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if !got[i].start.Equal(want[i].start) || !got[i].end.Equal(want[i].end) {
			t.Errorf("window %d: got %v, want %v", i, got[i], want[i])
		}
	}
}

// The feed writes a timed absence as instants, so it lands at its time in
// any subscriber's calendar.
func TestTimedAbsenceEncodesAsInstants(t *testing.T) {
	zone := time.FixedZone("CST", -6*3600)
	events := absenceEvents([]clock.Absence{{
		PersonID: "ada", PersonName: "Ada", TypeID: uuid.New(), TypeName: "Vacation", Day: clock.NewDate(2026, time.December, 14), Hours: 4,
		Start: time.Date(2026, time.December, 14, 13, 0, 0, 0, zone), End: time.Date(2026, time.December, 14, 17, 0, 0, 0, zone),
	}}, "ada")
	got := string(ical.Encode(ical.Calendar{Events: events}, time.Now()))
	if want := "DTSTART:20261214T190000Z\r\nDTEND:20261214T230000Z\r\nSUMMARY:Vacation\r\n"; !strings.Contains(got, want) {
		t.Errorf("missing %q in\n%s", want, got)
	}
}
