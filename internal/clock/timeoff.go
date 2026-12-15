package clock

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const timeOffColumns = `id, person_id, type_id, kind, day, hours::float8, start_time, end_time, note, status, decided_by, decided_at, decision_note`

// timeOffLocked is whether a time_off row (aliased o) is in a submitted or
// approved timesheet.
const timeOffLocked = `EXISTS (SELECT 1 FROM timesheets t WHERE t.workspace_id = o.workspace_id AND t.person_id = o.person_id
	AND t.status IN ('submitted', 'approved') AND o.day BETWEEN t.period_start AND t.period_end)`

func scanTimeOff(row pgx.Row) (TimeOff, error) {
	var t TimeOff
	var day time.Time
	var start, end pgtype.Time
	err := row.Scan(&t.ID, &t.PersonID, &t.TypeID, &t.Kind, &day, &t.Hours, &start, &end, &t.Note, &t.Status, &t.DecidedBy, &t.DecidedAt, &t.DecisionNote)
	t.Day = DateFromTime(day)
	t.StartTime, t.EndTime = formatClockTime(start), formatClockTime(end)
	return t, err
}

// scanTimeOffListed reads a row of timeOffColumns followed by timeOffLocked.
func scanTimeOffListed(row pgx.CollectableRow) (TimeOff, error) {
	var t TimeOff
	var day time.Time
	var start, end pgtype.Time
	err := row.Scan(&t.ID, &t.PersonID, &t.TypeID, &t.Kind, &day, &t.Hours, &start, &end, &t.Note, &t.Status, &t.DecidedBy, &t.DecidedAt, &t.DecisionNote, &t.Locked)
	t.Day = DateFromTime(day)
	t.StartTime, t.EndTime = formatClockTime(start), formatClockTime(end)
	return t, err
}

// clockTimeLayout is a time of day as the API writes it.
const clockTimeLayout = "15:04"

// parseClockTime reads an HH:MM time of day.
func parseClockTime(s string) (pgtype.Time, bool) {
	t, err := time.Parse(clockTimeLayout, s)
	if err != nil {
		return pgtype.Time{}, false
	}
	return pgtype.Time{Microseconds: int64(t.Hour()*60+t.Minute()) * int64(time.Minute/time.Microsecond), Valid: true}, true
}

// formatClockTime writes a time of day as HH:MM, or nothing for none.
func formatClockTime(t pgtype.Time) string {
	if !t.Valid {
		return ""
	}
	m := t.Microseconds / int64(time.Minute/time.Microsecond)
	return fmt.Sprintf("%02d:%02d", m/60, m%60)
}

// clockTimeOn is the instant a time of day falls on d in loc.
func clockTimeOn(d Date, t pgtype.Time, loc *time.Location) time.Time {
	m := int(t.Microseconds / int64(time.Minute/time.Microsecond))
	y, mo, day := d.Time().Date()
	return time.Date(y, mo, day, m/60, m%60, 0, 0, loc)
}

// describe fills in each one's type name and who decided it, by name.
func describe(ctx context.Context, q querier, list []TimeOff) error {
	if err := nameTypes(ctx, q, list); err != nil {
		return err
	}
	var ids []string
	for _, t := range list {
		if t.DecidedBy != "" {
			ids = append(ids, t.DecidedBy)
		}
	}
	names, err := personNames(ctx, q, ids)
	if err != nil {
		return err
	}
	for i := range list {
		list[i].DecidedByName = names[list[i].DecidedBy]
	}
	return nil
}

// TimeOff lists a person's time off on the days from..to.
func (s *Service) TimeOff(ctx context.Context, actor Actor, personID string, from, to Date) ([]TimeOff, error) {
	p, err := s.viewable(ctx, s.pool, actor, personID)
	if err != nil {
		return nil, err
	}
	return timeOff(ctx, s.pool, p.ID, from, to)
}

func timeOff(ctx context.Context, q querier, personID string, from, to Date) ([]TimeOff, error) {
	rows, err := q.Query(ctx, `SELECT `+prefixed("o", timeOffColumns)+`, `+timeOffLocked+` FROM time_off o
		WHERE o.workspace_id = $W AND o.person_id = $1 AND o.day BETWEEN $2 AND $3 ORDER BY o.day, o.kind`, personID, from.Time(), to.Time())
	if err != nil {
		return nil, fmt.Errorf("list time off: %w", err)
	}
	out, err := pgx.CollectRows(rows, scanTimeOffListed)
	if err != nil {
		return nil, fmt.Errorf("list time off: %w", err)
	}
	return out, describe(ctx, q, out)
}

// decidableBy limits time off (aliased o, its person p) to what actor may
// decide: that of anyone below them, however far down, or everyone's for an
// admin.
var decidableBy = `($1 OR (p.id <> $2 AND p.id IN ` + under("$2") + `))`

// PendingTimeOff lists the time off waiting for actor's decision: that of
// anyone below them, or everyone's for an admin.
func (s *Service) PendingTimeOff(ctx context.Context, actor Actor) ([]TimeOff, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+prefixed("o", timeOffColumns)+`, `+timeOffLocked+` FROM time_off o JOIN people p ON p.id = o.person_id AND p.workspace_id = o.workspace_id
		WHERE o.workspace_id = $W AND o.status = 'pending' AND `+decidableBy+`
		ORDER BY o.day, o.person_id`, actor.Admin, actor.ID)
	if err != nil {
		return nil, fmt.Errorf("list pending time off: %w", err)
	}
	out, err := pgx.CollectRows(rows, scanTimeOffListed)
	if err != nil {
		return nil, fmt.Errorf("list pending time off: %w", err)
	}
	return out, nameTypes(ctx, s.pool, out)
}

// unapprovedSince is how far back UnapprovedTimeOff looks: approving is
// optional, so what was never approved would otherwise pile up for good.
const unapprovedSince = 31

// UnapprovedTimeOff lists time off recorded where no approval is needed and
// that no one has approved yet, which actor may approve anyway: that of
// anyone active below them, or everyone's for an admin, from a month ago on.
func (s *Service) UnapprovedTimeOff(ctx context.Context, actor Actor) ([]TimeOff, error) {
	cfg, err := settings(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	since := s.TodayFor(cfg, actor.Person).AddDays(-unapprovedSince)
	rows, err := s.pool.Query(ctx, `SELECT `+prefixed("o", timeOffColumns)+`, `+timeOffLocked+` FROM time_off o JOIN people p ON p.id = o.person_id AND p.workspace_id = o.workspace_id
		WHERE o.workspace_id = $W AND o.status = 'approved' AND o.decided_by = '' AND p.active AND o.day >= $3 AND `+decidableBy+`
		ORDER BY o.day, o.person_id`, actor.Admin, actor.ID, since.Time())
	if err != nil {
		return nil, fmt.Errorf("list unapproved time off: %w", err)
	}
	out, err := pgx.CollectRows(rows, scanTimeOffListed)
	if err != nil {
		return nil, fmt.Errorf("list unapproved time off: %w", err)
	}
	return out, nameTypes(ctx, s.pool, out)
}

// prefixed qualifies a column list with a table alias.
func prefixed(alias, columns string) string {
	parts := strings.Split(columns, ", ")
	for i, c := range parts {
		parts[i] = alias + "." + c
	}
	return strings.Join(parts, ", ")
}

// TimeOffInput is a request for time off on a run of days.
type TimeOffInput struct {
	PersonID string    `json:"personId,omitempty" doc:"Whose time off. Defaults to the caller; a manager or admin can record it for someone else."`
	TypeID   uuid.UUID `json:"typeId,omitempty" doc:"Its type, one the workspace still offers. Required unless kind is given."`
	Kind     string    `json:"kind,omitempty" enum:"vacation,sick" doc:"Instead of typeId: how it's paid, which records it as the first type offered that's paid that way."`
	From     Date      `json:"from" format:"date"`
	To       Date      `json:"to" format:"date" doc:"The last day off; the same as from for one day."`
	Hours    float64   `json:"hours,omitempty" exclusiveMinimum:"0" maximum:"24" doc:"Hours off on each day. Leave it out to give startTime and endTime instead, which make it the time between them. On a company holiday that pays the person, only what it doesn't pay is recorded, and a day it pays in full is left out."`
	// StartTime and EndTime are when on each day it's taken, in place of hours.
	StartTime string `json:"startTime,omitempty" pattern:"^([01][0-9]|2[0-3]):[0-5][0-9]$" doc:"When on each day it starts, HH:MM in the person's time zone. With endTime, in place of hours; a calendar shows it then."`
	EndTime   string `json:"endTime,omitempty" pattern:"^([01][0-9]|2[0-3]):[0-5][0-9]$" doc:"When on each day it ends, HH:MM in the person's time zone, after startTime."`
	Weekends  bool   `json:"weekends,omitempty" doc:"Include Saturdays and Sundays in the run."`
	Note      string `json:"note,omitempty" maxLength:"2000"`
}

// window is the hours a request asks for on each day: those given, or the
// time between its start and end, which it is taken at.
func (in TimeOffInput) window() (hours float64, start, end pgtype.Time, err error) {
	if in.StartTime == "" && in.EndTime == "" {
		if !(in.Hours > 0 && in.Hours <= 24) {
			return 0, start, end, invalidField("hours", "more than 0 and at most 24, or give startTime and endTime")
		}
		return in.Hours, start, end, nil
	}
	start, ok := parseClockTime(in.StartTime)
	if !ok {
		return 0, start, end, invalidField("startTime", "a time of day, HH:MM, with endTime")
	}
	end, ok = parseClockTime(in.EndTime)
	if !ok {
		return 0, start, end, invalidField("endTime", "a time of day, HH:MM, with startTime")
	}
	if end.Microseconds <= start.Microseconds {
		return 0, start, end, invalidField("endTime", "must be after startTime")
	}
	hours = math.Round(float64(end.Microseconds-start.Microseconds)/float64(time.Hour/time.Microsecond)*100) / 100
	if in.Hours != 0 && in.Hours != hours {
		return 0, start, end, invalidField("hours", "must be the time between startTime and endTime, or left out")
	}
	return hours, start, end, nil
}

// maxTimeOffDays bounds one request, so a mistyped year can't write
// thousands of rows.
const maxTimeOffDays = 92

// RequestTimeOff records time off on each day of a run. It waits for a
// decision when the organization approves time off; when it doesn't, it
// counts at once, with no one named as approving it. A company holiday that
// pays the person already pays its hours, so a day off on one takes only
// the rest, and nothing where the holiday pays all of it.
func (s *Service) RequestTimeOff(ctx context.Context, actor Actor, in TimeOffInput) ([]TimeOff, error) {
	p, err := s.writable(ctx, s.pool, actor, in.PersonID)
	if err != nil {
		return nil, err
	}
	if in.To.Before(in.From) {
		return nil, invalidField("to", "must not be before from")
	}
	if in.To.DaysSince(in.From) >= maxTimeOffDays {
		return nil, invalidField("to", fmt.Sprintf("at most %d days in one request", maxTimeOffDays))
	}
	asked, start, end, err := in.window()
	if err != nil {
		return nil, err
	}
	var out []TimeOff
	err = s.tx(ctx, p.ID, func(tx querier) error {
		cfg, err := settings(ctx, tx)
		if err != nil {
			return err
		}
		typ, err := typeFor(ctx, tx, in.TypeID, in.Kind)
		if err != nil {
			return err
		}
		if typ.Archived {
			return invalidField("typeId", typ.Name+" is no longer offered")
		}
		// Where no approval is needed it counts at once, approved by no one.
		status := StatusApproved
		if cfg.ApproveTimeOff {
			status = StatusPending
		}
		holidays, _, err := holidayDays(ctx, tx, in.From, in.To)
		if err != nil {
			return err
		}
		paidByHoliday := false
		for d := in.From; !d.After(in.To); d = d.AddDays(1) {
			if wd := d.Weekday(); !in.Weekends && (wd == time.Saturday || wd == time.Sunday) {
				continue
			}
			hours := asked
			if h, ok := holidays[d]; ok && p.HolidayPay && p.Employed(d) {
				hours = math.Round((asked-h.Hours)*100) / 100
				if hours <= 0 {
					paidByHoliday = true
					continue
				}
			}
			if err := dayLocked(ctx, tx, p.ID, d); err != nil {
				return err
			}
			t, err := scanTimeOff(tx.QueryRow(ctx, `INSERT INTO time_off (id, workspace_id, person_id, type_id, kind, day, hours, start_time, end_time, note, status)
				VALUES ($1, $W, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING `+timeOffColumns,
				newID(), p.ID, typ.ID, typ.PaysAs, d.Time(), hours, start, end, strings.TrimSpace(in.Note), status))
			if isUniqueViolation(err) {
				return ErrOverlap.Newf("%s is already recorded on %s", typ.Name, d)
			}
			if err != nil {
				return fmt.Errorf("record time off: %w", err)
			}
			t.TypeName = typ.Name
			out = append(out, t)
		}
		if len(out) == 0 && paidByHoliday {
			return invalidField("from", "company holidays already pay every day of the run")
		}
		if len(out) == 0 {
			return invalidField("from", "the run has no weekdays")
		}
		return audit(ctx, tx, actor, "time_off.request", p.ID, out)
	})
	return out, err
}

func dayLocked(ctx context.Context, q querier, personID string, d Date) error {
	var locked bool
	if err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM timesheets WHERE person_id = $1 AND workspace_id = $W
		AND status IN ('submitted', 'approved') AND $2 BETWEEN period_start AND period_end)`, personID, d.Time()).Scan(&locked); err != nil {
		return fmt.Errorf("check lock: %w", err)
	}
	if locked {
		return ErrLocked.New("")
	}
	return nil
}

func timeOffByID(ctx context.Context, q querier, id uuid.UUID) (TimeOff, error) {
	t, err := scanTimeOff(q.QueryRow(ctx, `SELECT `+timeOffColumns+` FROM time_off WHERE id = $1 AND workspace_id = $W`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return t, notFound("time off")
	}
	if err != nil {
		return t, fmt.Errorf("read time off: %w", err)
	}
	return t, nil
}

// CancelTimeOff removes time off on a day whose timesheet isn't submitted.
func (s *Service) CancelTimeOff(ctx context.Context, actor Actor, id uuid.UUID) error {
	t, err := timeOffByID(ctx, s.pool, id)
	if err != nil {
		return err
	}
	if _, err := s.writable(ctx, s.pool, actor, t.PersonID); err != nil {
		return notFound("time off")
	}
	return s.tx(ctx, t.PersonID, func(tx querier) error {
		if err := dayLocked(ctx, tx, t.PersonID, t.Day); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM time_off WHERE id = $1 AND workspace_id = $W`, id); err != nil {
			return fmt.Errorf("cancel time off: %w", err)
		}
		gone := []TimeOff{t}
		if err := nameTypes(ctx, tx, gone); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "time_off.cancel", t.PersonID, gone[0])
	})
}

// DecideTimeOff approves or rejects pending time off. Time off recorded
// where no approval is needed can be approved too, which names who approved
// it, but not rejected: nothing was waiting on it.
func (s *Service) DecideTimeOff(ctx context.Context, actor Actor, id uuid.UUID, approve bool, note string) (TimeOff, error) {
	t, err := timeOffByID(ctx, s.pool, id)
	if err != nil {
		return t, err
	}
	if _, err := s.decidable(ctx, s.pool, actor, t.PersonID); err != nil {
		return t, err
	}
	status := StatusRejected
	if approve {
		status = StatusApproved
	}
	err = s.tx(ctx, t.PersonID, func(tx querier) error {
		t, err = scanTimeOff(tx.QueryRow(ctx, `UPDATE time_off SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
			WHERE id = $1 AND workspace_id = $W AND (status = 'pending' OR ($5 AND status = 'approved' AND decided_by = ''))
			RETURNING `+timeOffColumns, id, status, actor.ID, strings.TrimSpace(note), approve))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotSubmitted.New("")
		}
		if err != nil {
			return fmt.Errorf("decide time off: %w", err)
		}
		decided := []TimeOff{t}
		if err := describe(ctx, tx, decided); err != nil {
			return err
		}
		t = decided[0]
		return audit(ctx, tx, actor, "time_off."+status, t.PersonID, t)
	})
	return t, err
}
