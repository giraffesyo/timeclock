package clock

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Exceptions lists what payroll should look at in the pay period containing
// day, for the people whose time actor may see.
func (s *Service) Exceptions(ctx context.Context, actor Actor, day Date) ([]Exception, error) {
	cfg, err := s.Settings(ctx)
	if err != nil {
		return nil, err
	}
	team, err := s.Team(ctx, actor, day)
	if err != nil {
		return nil, err
	}
	limit := time.Duration(cfg.LongEntryHours * float64(time.Hour))

	out := []Exception{}
	for _, sum := range team {
		p := sum.Person
		add := func(e Exception) {
			e.PersonID, e.PersonName = p.ID, p.Name
			out = append(out, e)
		}

		long, err := s.longEntries(ctx, p.ID, sum.Period, cfg.LocationOf(p), limit)
		if err != nil {
			return nil, err
		}
		for _, e := range long {
			add(e)
		}

		ended := sum.Period.End.Before(s.TodayFor(cfg, p))
		nothing := false
		switch {
		case !p.SubmitsTimesheets:
			// Time for reports only: nothing to submit, approve or chase.
		case sum.Timesheet == nil && !p.EmployedDuring(sum.Period):
			// Not employed then, such as before they started: no timesheet to chase.
		case sum.Timesheet == nil && ended && sum.Regular+sum.Overtime+sum.Vacation+sum.Sick+sum.Holiday+sum.UnpaidTimeOff+sum.SeparateTimeOff+sum.PendingTimeOff == 0 && !sum.Running:
			add(Exception{Kind: ExceptionNoTime})
			nothing = true
		case sum.Timesheet == nil && ended:
			add(Exception{Kind: ExceptionNotSubmitted})
		case sum.Timesheet != nil && sum.Timesheet.Status == StatusRejected:
			add(Exception{Kind: ExceptionRejected})
		case sum.Timesheet != nil && sum.Timesheet.Status == StatusSubmitted && ended:
			add(Exception{Kind: ExceptionAwaitingApproval})
		}
		if sum.PendingTimeOff > 0 {
			add(Exception{Kind: ExceptionTimeOffPending, Hours: sum.PendingTimeOff})
		}
		// Expected hours are their own setting, so they apply to people who
		// track time for reports only too. "No time" already says it all.
		if sum.ShortHours > 0 && !nothing {
			add(Exception{Kind: ExceptionShortHours, Hours: sum.ShortHours})
		}
	}
	return out, nil
}

// longEntries finds a person's entries in a period that ran past the limit:
// finished ones, and a clock still running.
func (s *Service) longEntries(ctx context.Context, personID string, period Period, loc *time.Location, limit time.Duration) ([]Exception, error) {
	// Planned time counts only as it passes, so an entry is long once its past part is.
	rows, err := s.pool.Query(ctx, `SELECT id, started_at, ended_at FROM time_entries
		WHERE workspace_id = $W AND person_id = $1 AND started_at >= $2 AND started_at < $3
		AND least(coalesce(ended_at, $4), $4) - started_at > $5 ORDER BY started_at`,
		personID, period.Start.In(loc), period.End.AddDays(1).In(loc), s.now(), limit)
	if err != nil {
		return nil, fmt.Errorf("find long entries: %w", err)
	}
	var out []Exception
	var id uuid.UUID
	var start time.Time
	var end *time.Time
	if _, err := pgx.ForEachRow(rows, []any{&id, &start, &end}, func() error {
		day := DateOf(start, loc)
		e := Exception{Kind: ExceptionLongEntry, Day: &day, EntryID: &id}
		if end == nil {
			e.Kind = ExceptionClockRunning
			e.Hours = Hours(s.now().Sub(start))
		} else {
			e.Hours = Hours(minTime(*end, s.now()).Sub(start))
		}
		out = append(out, e)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("find long entries: %w", err)
	}
	return out, nil
}

// Payroll returns everyone's pay period containing day, for the export.
func (s *Service) Payroll(ctx context.Context, actor Actor, day Date) ([]PeriodSummary, error) {
	if !actor.Admin {
		return nil, forbidden("only an admin runs payroll reports")
	}
	team, err := s.Team(ctx, actor, day)
	if err != nil {
		return nil, err
	}
	// People who don't submit timesheets track time for reports only.
	out := team[:0]
	for _, sum := range team {
		if sum.Person.SubmitsTimesheets {
			out = append(out, sum)
		}
	}
	return out, nil
}

// ProjectReport adds up finished time on the days from..to by project and
// person, for the people whose time actor may see. Time is cut at the first
// and last midnight where each person is, so an entry across one counts only
// its part inside.
func (s *Service) ProjectReport(ctx context.Context, actor Actor, from, to Date) ([]ProjectHours, error) {
	if to.Before(from) {
		return nil, invalidField("to", "must not be before from")
	}
	cfg, err := s.Settings(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
		WITH e AS (
			SELECT t.*, pe.name AS person_name, pe.active AS person_active,
				($1::timestamp AT TIME ZONE coalesce(nullif(pe.timezone, ''), $5)) AS lo,
				($2::timestamp AT TIME ZONE coalesce(nullif(pe.timezone, ''), $5)) AS hi
			FROM time_entries t JOIN people pe ON pe.id = t.person_id AND pe.workspace_id = t.workspace_id
			WHERE t.workspace_id = $W AND t.ended_at IS NOT NULL
			AND ($3 OR pe.id = $4 OR pe.id IN `+under("$4")+`)
		)
		SELECT coalesce(c.name, ''), coalesce(p.id::text, ''), coalesce(p.name, ''), coalesce(p.code, ''), coalesce(p.billable, false),
			e.person_id, e.person_name, e.person_active,
			extract(epoch FROM sum(least(e.ended_at, e.hi, $6) - greatest(e.started_at, e.lo)))::float8
		FROM e
		LEFT JOIN projects p ON p.id = e.project_id
		LEFT JOIN customers c ON c.id = p.customer_id
		-- Planned time counts only as it passes.
		WHERE e.started_at < least(e.hi, $6) AND e.ended_at > e.lo
		GROUP BY c.name, p.id, p.name, p.code, p.billable, e.person_id, e.person_name, e.person_active
		ORDER BY lower(coalesce(c.name, '')), lower(coalesce(p.name, '')), lower(e.person_name)`,
		from.Time(), to.AddDays(1).Time(), actor.Admin, actor.ID, cfg.Timezone, s.now())
	if err != nil {
		return nil, fmt.Errorf("project report: %w", err)
	}
	out := []ProjectHours{}
	var h ProjectHours
	var seconds float64
	if _, err := pgx.ForEachRow(rows, []any{&h.CustomerName, &h.ProjectID, &h.ProjectName, &h.ProjectCode, &h.Billable, &h.PersonID, &h.PersonName, &h.Active, &seconds}, func() error {
		h.Hours = Hours(time.Duration(seconds * float64(time.Second)))
		out = append(out, h)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("project report: %w", err)
	}
	return out, nil
}

// AuditEntry is one change to payroll data.
type AuditEntry struct {
	ID       uuid.UUID      `json:"id"`
	At       time.Time      `json:"at"`
	Actor    string         `json:"actor"`
	Action   string         `json:"action"`
	PersonID string         `json:"personId,omitempty"`
	Detail   map[string]any `json:"detail"`
}

// AuditQuery picks a page of the audit log, newest first.
type AuditQuery struct {
	// PersonID keeps only changes to this person's time; empty keeps everything.
	PersonID string
	// Before is the last entry of the page before: this page goes on from it.
	Before *uuid.UUID
	// Until starts the log at the end of this day, in the organization's time zone.
	Until *Date
	Limit int
}

// Audit lists a page of changes, newest first, and whether older ones
// follow. Only an auditor reads it: the host decides who, and being an
// admin is not enough.
func (s *Service) Audit(ctx context.Context, actor Actor, q AuditQuery) ([]AuditEntry, bool, error) {
	if !actor.Auditor {
		return nil, false, forbidden("only an auditor reads the audit log")
	}
	cfg, err := s.Settings(ctx)
	if err != nil {
		return nil, false, err
	}
	var until *time.Time
	if q.Until != nil {
		end := q.Until.AddDays(1).Time()
		until = &end
	}
	// One more than the page, to know whether there are older ones.
	rows, err := s.pool.Query(ctx, `SELECT id, at, actor, action, person_id, detail FROM audit_log
		WHERE workspace_id = $W AND ($1 = '' OR person_id = $1)
		AND ($2::uuid IS NULL OR (at, id) < (SELECT at, id FROM audit_log WHERE workspace_id = $W AND id = $2))
		AND ($3::timestamp IS NULL OR at < ($3::timestamp AT TIME ZONE $4))
		ORDER BY at DESC, id DESC LIMIT $5`, q.PersonID, q.Before, until, cfg.Timezone, q.Limit+1)
	if err != nil {
		return nil, false, fmt.Errorf("read audit log: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (AuditEntry, error) {
		var a AuditEntry
		var detail any
		err := row.Scan(&a.ID, &a.At, &a.Actor, &a.Action, &a.PersonID, &detail)
		// Detail is an object for one record and a list for several.
		if m, ok := detail.(map[string]any); ok {
			a.Detail = m
		} else {
			a.Detail = map[string]any{"items": detail}
		}
		return a, err
	})
	if err != nil {
		return nil, false, fmt.Errorf("read audit log: %w", err)
	}
	if len(out) > q.Limit {
		return out[:q.Limit], true, nil
	}
	return out, false, nil
}

// AuditPerson is who someone the audit log mentions is: no more than that.
type AuditPerson struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Email     string `json:"email"`
	AvatarURL string `json:"avatarUrl"`
}

// AuditPeople names everyone in the workspace, for an auditor reading the
// log. An auditor need not be an admin, and People shows them only their own
// and that of the people below them.
func (s *Service) AuditPeople(ctx context.Context, actor Actor) ([]AuditPerson, error) {
	if !actor.Auditor {
		return nil, forbidden("only an auditor reads the audit log")
	}
	rows, err := s.pool.Query(ctx, `SELECT id, name, email, avatar_url FROM people WHERE workspace_id = $W ORDER BY lower(name), id`)
	if err != nil {
		return nil, fmt.Errorf("list people in the audit log: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[AuditPerson])
	if err != nil {
		return nil, fmt.Errorf("list people in the audit log: %w", err)
	}
	return out, nil
}
