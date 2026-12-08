package clock

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giraffesyo/timeclock/host"
)

// Service is Timeclock's payroll data and its rules. Every method takes the
// Actor it acts for and refuses what that person may not do.
type Service struct {
	// raw is the pool itself, for transactions and for what is about no
	// workspace. pool is the same pool for one workspace: see scoped.
	raw  *pgxpool.Pool
	pool scoped
	ws   uuid.UUID
	// now is the clock, replaceable in tests.
	now func() time.Time
}

// New returns a Service on a pool whose search_path is Timeclock's schema.
func New(pool *pgxpool.Pool) *Service {
	return &Service{raw: pool, pool: scoped{q: pool}, now: time.Now}
}

// querier is the part of a pool or transaction the queries use.
type querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func newID() uuid.UUID { return uuid.Must(uuid.NewV7()) }

// tx runs fn in a transaction that holds a lock on one person's time, so
// two requests can't both pass the overlap or lock checks and then write.
func (s *Service) tx(ctx context.Context, personID string, fn func(tx querier) error) error {
	return pgx.BeginFunc(ctx, s.raw, func(tx pgx.Tx) error {
		q := scoped{q: tx, ws: s.ws}
		if personID != "" {
			key := "timeclock/person/" + s.ws.String() + "/" + personID
			if _, err := q.Exec(ctx, globalSQL+`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, key); err != nil {
				return fmt.Errorf("lock person: %w", err)
			}
		}
		return fn(q)
	})
}

// audit records a change to payroll data in the same transaction as the
// change, so one never exists without the other.
func audit(ctx context.Context, q querier, actor Actor, action, personID string, detail any) error {
	raw, err := json.Marshal(detail)
	if err != nil {
		return fmt.Errorf("audit detail: %w", err)
	}
	if _, err := q.Exec(ctx,
		`INSERT INTO audit_log (id, workspace_id, actor, action, person_id, detail) VALUES ($1, $W, $2, $3, $4, $5)`,
		newID(), actor.ID, action, personID, raw); err != nil {
		return fmt.Errorf("write audit log: %w", err)
	}
	return nil
}

// --- Settings ---

const settingsColumns = `timezone, pay_cycle, cycle_anchor, week_start, overtime_weekly_hours::float8,
	approve_timesheets, approve_time_off, require_project, require_description, long_entry_hours::float8, submit_timesheets, holiday_pay,
	planned_time, time_off_pay, expected_weekly_hours::float8`

func scanSettings(row pgx.Row) (Settings, error) {
	var s Settings
	var anchor time.Time
	err := row.Scan(&s.Timezone, &s.PayCycle, &anchor, &s.WeekStart, &s.OvertimeWeeklyHours,
		&s.ApproveTimesheets, &s.ApproveTimeOff, &s.RequireProject, &s.RequireDescription, &s.LongEntryHours, &s.SubmitTimesheets, &s.HolidayPay,
		&s.PlannedTime, &s.TimeOffPay, &s.ExpectedWeeklyHours)
	s.CycleAnchor = DateFromTime(anchor)
	return s, err
}

// Settings returns how the organization runs payroll.
func (s *Service) Settings(ctx context.Context) (Settings, error) {
	return settings(ctx, s.pool)
}

func settings(ctx context.Context, q querier) (Settings, error) {
	out, err := scanSettings(q.QueryRow(ctx, `SELECT `+settingsColumns+` FROM settings WHERE workspace_id = $W`))
	if err != nil {
		return out, fmt.Errorf("read settings: %w", err)
	}
	return out, nil
}

// UpdateSettings changes how payroll runs. Timesheets already submitted keep
// the pay period they were submitted for.
func (s *Service) UpdateSettings(ctx context.Context, actor Actor, in Settings) (Settings, error) {
	if !actor.Admin {
		return Settings{}, forbidden("only an admin changes payroll settings")
	}
	if _, err := time.LoadLocation(in.Timezone); err != nil || in.Timezone == "" {
		return Settings{}, invalidField("timezone", "not an IANA time zone")
	}
	if in.ExpectedWeeklyHours < 0 || in.ExpectedWeeklyHours > 168 {
		return Settings{}, invalidField("expectedWeeklyHours", "must be from 0 to 168")
	}
	err := s.tx(ctx, "", func(tx querier) error {
		before, err := settings(ctx, tx)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE settings SET timezone = $1, pay_cycle = $2, cycle_anchor = $3, week_start = $4,
			overtime_weekly_hours = $5, approve_timesheets = $6, approve_time_off = $7, require_project = $8,
			long_entry_hours = $9, require_description = $10, submit_timesheets = $12, holiday_pay = $13, planned_time = $14, time_off_pay = $15,
			expected_weekly_hours = $16, updated_at = now(), updated_by = $11 WHERE workspace_id = $W`,
			in.Timezone, in.PayCycle, in.CycleAnchor.Time(), in.WeekStart, in.OvertimeWeeklyHours,
			in.ApproveTimesheets, in.ApproveTimeOff, in.RequireProject, in.LongEntryHours, in.RequireDescription, actor.ID, in.SubmitTimesheets, in.HolidayPay, in.PlannedTime, in.TimeOffPay,
			in.ExpectedWeeklyHours); err != nil {
			return fmt.Errorf("update settings: %w", err)
		}
		return audit(ctx, tx, actor, "settings.update", "", map[string]any{"before": before, "after": in})
	})
	if err != nil {
		return Settings{}, err
	}
	return s.Settings(ctx)
}

// --- People ---

const personColumns = `id, name, email, timezone, CASE WHEN manager_id <> '' THEN manager_id ELSE host_manager_id END,
	overtime_exempt, payroll_id, active, avatar_url, host_manager_id, manager_id, submits_timesheets,
	coalesce(submits_timesheets, (SELECT submit_timesheets FROM settings WHERE settings.workspace_id = people.workspace_id)),
	host_admin, host_admin OR admin, holiday_pay,
	coalesce(holiday_pay, (SELECT holiday_pay FROM settings WHERE settings.workspace_id = people.workspace_id)), time_off_pay,
	coalesce(time_off_pay, (SELECT time_off_pay FROM settings WHERE settings.workspace_id = people.workspace_id)),
	(SELECT coalesce(json_agg(json_build_object('started', e.started, 'lastDay', e.last_day) ORDER BY e.started), '[]'::json)
		FROM employment e WHERE e.workspace_id = people.workspace_id AND e.person_id = people.id),
	expected_weekly_hours::float8,
	coalesce(expected_weekly_hours, (SELECT expected_weekly_hours FROM settings WHERE settings.workspace_id = people.workspace_id))::float8,
	name_set_here`

func scanPerson(row pgx.Row) (Person, error) {
	var p Person
	var employment []byte
	err := row.Scan(&p.ID, &p.Name, &p.Email, &p.Timezone, &p.ManagerID, &p.OvertimeExempt, &p.PayrollID, &p.Active, &p.AvatarURL,
		&p.DirectoryManagerID, &p.ManagerOverrideID, &p.SubmitsTimesheetsOverride, &p.SubmitsTimesheets, &p.HostAdmin, &p.Admin,
		&p.HolidayPayOverride, &p.HolidayPay, &p.TimeOffPayOverride, &p.TimeOffPay, &employment,
		&p.ExpectedWeeklyHoursOverride, &p.ExpectedWeeklyHours, &p.NameSetHere)
	if err != nil {
		return p, err
	}
	if err := json.Unmarshal(employment, &p.Employment); err != nil {
		return p, fmt.Errorf("read employment: %w", err)
	}
	return p, nil
}

// maxEmployment bounds how many stints one person has.
const maxEmployment = 50

// checkEmployment puts stints in order and refuses ones that overlap, end
// before they start, or come after one still going.
func checkEmployment(periods []EmploymentPeriod) ([]EmploymentPeriod, error) {
	if len(periods) > maxEmployment {
		return nil, invalidField("employment", fmt.Sprintf("at most %d periods", maxEmployment))
	}
	out := slices.Clone(periods)
	slices.SortFunc(out, func(a, b EmploymentPeriod) int { return a.Started.Time().Compare(b.Started.Time()) })
	for i, e := range out {
		if e.Started.IsZero() {
			return nil, invalidField("employment", "every period needs the day it started")
		}
		if e.LastDay != nil && e.LastDay.Before(e.Started) {
			return nil, invalidField("employment", fmt.Sprintf("the period from %s ends before it starts", e.Started))
		}
		if i == 0 {
			continue
		}
		prev := out[i-1]
		if prev.LastDay == nil {
			return nil, invalidField("employment", fmt.Sprintf("the period from %s is still going, so it needs a last day before another starts", prev.Started))
		}
		if !e.Started.After(*prev.LastDay) {
			return nil, invalidField("employment", fmt.Sprintf("the periods from %s and %s overlap", prev.Started, e.Started))
		}
	}
	return out, nil
}

// setEmployment replaces a person's stints with ones checkEmployment passed.
func setEmployment(ctx context.Context, q querier, personID string, periods []EmploymentPeriod) error {
	if _, err := q.Exec(ctx, `DELETE FROM employment WHERE workspace_id = $W AND person_id = $1`, personID); err != nil {
		return fmt.Errorf("set employment: %w", err)
	}
	for _, e := range periods {
		var last *time.Time
		if e.LastDay != nil {
			t := e.LastDay.Time()
			last = &t
		}
		if _, err := q.Exec(ctx, `INSERT INTO employment (workspace_id, person_id, started, last_day) VALUES ($W, $1, $2, $3)`,
			personID, e.Started.Time(), last); err != nil {
			return fmt.Errorf("set employment: %w", err)
		}
	}
	return nil
}

// Sync records the host's current answer about a person and returns them as
// an Actor. It is called for the caller of every request, so the people
// table always has everyone who has used Timeclock.
func (s *Service) Sync(ctx context.Context, hp host.Person) (Actor, error) {
	p, err := scanPerson(s.pool.QueryRow(ctx, `
		INSERT INTO people (id, workspace_id, name, email, host_manager_id, avatar_url, host_admin) VALUES ($1, $W, $2, $3, $4, $5, $6)
		ON CONFLICT (workspace_id, id) DO UPDATE SET
			-- A name an admin set here stays; the directory's doesn't replace it.
			name = CASE WHEN people.name_set_here THEN people.name ELSE EXCLUDED.name END, email = EXCLUDED.email,
			host_manager_id = EXCLUDED.host_manager_id, avatar_url = EXCLUDED.avatar_url, host_admin = EXCLUDED.host_admin, updated_at = now()
		WHERE (people.name, people.email, people.host_manager_id, people.avatar_url, people.host_admin)
			IS DISTINCT FROM (CASE WHEN people.name_set_here THEN people.name ELSE EXCLUDED.name END,
				EXCLUDED.email, EXCLUDED.host_manager_id, EXCLUDED.avatar_url, EXCLUDED.host_admin)
		RETURNING `+personColumns, hp.ID, hp.Name, hp.Email, hp.ManagerID, hp.AvatarURL, hp.Admin))
	if errors.Is(err, pgx.ErrNoRows) { // nothing changed, so nothing was returned
		p, err = scanPerson(s.pool.QueryRow(ctx, `SELECT `+personColumns+` FROM people WHERE id = $1 AND workspace_id = $W`, hp.ID))
	}
	if err != nil {
		return Actor{}, fmt.Errorf("sync person: %w", err)
	}
	return Actor{Person: p, Admin: p.Admin, Auditor: hp.Auditor}, nil
}

// SetAdmin grants a person admin in Timeclock, or takes the grant back.
// Someone the host makes an admin stays one: only the host can change that.
// No one takes their own admin away, so a workspace can't lock itself out.
func (s *Service) SetAdmin(ctx context.Context, actor Actor, id string, admin bool) (Person, error) {
	if !actor.Admin {
		return Person{}, forbidden("only an admin changes who is an admin")
	}
	if id == actor.ID && !admin {
		return Person{}, forbidden("you can't take away your own admin")
	}
	var out Person
	err := s.tx(ctx, id, func(tx querier) error {
		before, err := person(ctx, tx, id)
		if err != nil {
			return err
		}
		out, err = scanPerson(tx.QueryRow(ctx, `UPDATE people SET admin = $2, updated_at = now()
			WHERE id = $1 AND workspace_id = $W RETURNING `+personColumns, id, admin))
		if err != nil {
			return fmt.Errorf("set admin: %w", err)
		}
		return audit(ctx, tx, actor, "person.admin", id, map[string]any{"before": before.Admin, "after": out.Admin, "granted": admin})
	})
	return out, err
}

// SyncAll records everyone in the host's directory, so admins can assign
// managers and report on people who haven't opened Timeclock yet.
func (s *Service) SyncAll(ctx context.Context, people []host.Person) error {
	for _, hp := range people {
		if _, err := s.Sync(ctx, hp); err != nil {
			return err
		}
	}
	return nil
}

func person(ctx context.Context, q querier, id string) (Person, error) {
	p, err := scanPerson(q.QueryRow(ctx, `SELECT `+personColumns+` FROM people WHERE id = $1 AND workspace_id = $W`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return p, notFound("person")
	}
	if err != nil {
		return p, fmt.Errorf("read person: %w", err)
	}
	return p, nil
}

// managerOf is a person's manager as it applies: their local override, or
// else the host directory's. alias is the people table's alias, if any.
func managerOf(alias string) string {
	if alias != "" {
		alias += "."
	}
	return `(CASE WHEN ` + alias + `manager_id <> '' THEN ` + alias + `manager_id ELSE ` + alias + `host_manager_id END)`
}

// under is a subquery of the ids of everyone below the person whose id is
// the placeholder managerParam: their reports, their reports' reports, and
// so on down. UNION stops at anyone already reached, so a loop in the host's
// directory can't make it run forever.
func under(managerParam string) string {
	return `(WITH RECURSIVE tree(id) AS (
			SELECT id FROM people WHERE workspace_id = $W AND ` + managerOf("") + ` = ` + managerParam + `
			UNION
			SELECT p.id FROM people p JOIN tree t ON ` + managerOf("p") + ` = t.id WHERE p.workspace_id = $W
		) SELECT id FROM tree)`
}

// canView reports whether actor may see p's time: their own, anyone's below
// them, however far down, or anyone's for an admin.
func canView(ctx context.Context, q querier, actor Actor, p Person) (bool, error) {
	if actor.Admin || actor.ID == p.ID {
		return true, nil
	}
	// Up p's chain of managers, looking for the actor. A loop in the host's
	// directory ends the walk, as does a manager who never signed in.
	seen := map[string]bool{p.ID: true}
	for next := p.ManagerID; next != "" && !seen[next]; {
		if next == actor.ID {
			return true, nil
		}
		seen[next] = true
		err := q.QueryRow(ctx, `SELECT `+managerOf("")+` FROM people WHERE id = $1 AND workspace_id = $W`, next).Scan(&next)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, fmt.Errorf("read manager: %w", err)
		}
	}
	return false, nil
}

// viewable returns the person, refusing an actor who may not see their time.
// A person the actor may not see is reported as not found, so ids can't be
// probed.
func (s *Service) viewable(ctx context.Context, q querier, actor Actor, personID string) (Person, error) {
	if personID == "" || personID == actor.ID {
		return actor.Person, nil
	}
	p, err := person(ctx, q, personID)
	if err != nil {
		return p, err
	}
	ok, err := canView(ctx, q, actor, p)
	if err != nil {
		return p, err
	}
	if !ok {
		return p, notFound("person")
	}
	return p, nil
}

// decidable is viewable for approving: the person's manager or an admin, and
// never a manager deciding their own time.
func (s *Service) decidable(ctx context.Context, q querier, actor Actor, personID string) (Person, error) {
	p, err := s.viewable(ctx, q, actor, personID)
	if err != nil {
		return p, err
	}
	if actor.Admin {
		return p, nil
	}
	if p.ID == actor.ID {
		return p, ErrOwnApproval.New("").AsDenial()
	}
	if p.ManagerID != actor.ID {
		return p, forbidden("only the person's manager or an admin decides this")
	}
	return p, nil
}

// People lists the people whose time actor may see: everyone for an admin,
// otherwise the actor and everyone below them.
func (s *Service) People(ctx context.Context, actor Actor) ([]Person, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+personColumns+` FROM people
		WHERE workspace_id = $W
		AND ($1 OR id = $2 OR id IN `+under("$2")+`)
		ORDER BY lower(name), id`, actor.Admin, actor.ID)
	if err != nil {
		return nil, fmt.Errorf("list people: %w", err)
	}
	people, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Person, error) { return scanPerson(row) })
	if err != nil {
		return nil, fmt.Errorf("list people: %w", err)
	}
	return people, nil
}

// PersonUpdate is what an admin sets on a person.
type PersonUpdate struct {
	Timezone       string `json:"timezone" doc:"The IANA time zone their days are cut in. Empty uses the organization's."`
	ManagerID      string `json:"managerId" doc:"Who approves this person's time. Empty defers to the host's directory."`
	OvertimeExempt bool   `json:"overtimeExempt"`
	PayrollID      string `json:"payrollId" maxLength:"64"`
	Active         bool   `json:"active" doc:"Inactive people are left out of payroll reports and exceptions."`
	// SubmitsTimesheets is this person's own choice; absent or null follows the workspace.
	SubmitsTimesheets *bool `json:"submitsTimesheets,omitempty" nullable:"true" doc:"Whether they submit timesheets and are in payroll. Absent or null follows the workspace's setting."`
	// HolidayPay is this person's own choice; absent or null follows the workspace.
	HolidayPay *bool `json:"holidayPay,omitempty" nullable:"true" doc:"Whether they are paid for company holidays. Absent or null follows the workspace's setting."`
	// TimeOffPay is this person's own choice; absent or null follows the workspace.
	TimeOffPay *bool `json:"timeOffPay,omitempty" nullable:"true" doc:"Whether the time off they record is paid. Absent or null follows the workspace's setting."`
	// Employment is when they worked here; absent or null is none.
	Employment []EmploymentPeriod `json:"employment,omitempty" nullable:"true" maxItems:"50" doc:"When they worked here, a stint each: company holidays pay them inside a stint, and expected hours and timesheets apply in one. Stints can't overlap, and only the latest may still be going. Absent, null or empty sets none: they're treated as employed while active."`
	// ExpectedWeeklyHours is this person's own; absent or null follows the workspace.
	ExpectedWeeklyHours *float64 `json:"expectedWeeklyHours,omitempty" nullable:"true" minimum:"0" maximum:"168" doc:"Hours a week they're expected to account for, worked or off; 0 expects none. Absent or null follows the workspace's setting."`
	// Name renames them; absent or null keeps their name.
	Name *string `json:"name,omitempty" nullable:"true" maxLength:"120" doc:"Their name, set here: the host's directory no longer replaces it. Empty follows the directory again, from their next sign-in. Absent or null keeps their name as it is."`
}

// UpdatePerson sets a person's manager and payroll details.
func (s *Service) UpdatePerson(ctx context.Context, actor Actor, id string, in PersonUpdate) (Person, error) {
	if !actor.Admin {
		return Person{}, forbidden("only an admin changes people")
	}
	if err := checkTimezone(in.Timezone); err != nil {
		return Person{}, err
	}
	if h := in.ExpectedWeeklyHours; h != nil && (*h < 0 || *h > 168) {
		return Person{}, invalidField("expectedWeeklyHours", "must be from 0 to 168")
	}
	if in.Name != nil && len([]rune(strings.TrimSpace(*in.Name))) > 120 {
		return Person{}, invalidField("name", "at most 120 characters")
	}
	employment, err := checkEmployment(in.Employment)
	if err != nil {
		return Person{}, err
	}
	var out Person
	err = s.tx(ctx, id, func(tx querier) error {
		before, err := person(ctx, tx, id)
		if err != nil {
			return err
		}
		if in.ManagerID != "" {
			if err := checkManager(ctx, tx, id, in.ManagerID); err != nil {
				return err
			}
		}
		if err := setEmployment(ctx, tx, id, employment); err != nil {
			return err
		}
		// A new name is set here and stays; empty follows the directory again.
		var name *string
		if in.Name != nil {
			trimmed := strings.TrimSpace(*in.Name)
			name = &trimmed
		}
		out, err = scanPerson(tx.QueryRow(ctx, `UPDATE people SET manager_id = $2, overtime_exempt = $3, payroll_id = $4,
			active = $5, timezone = $6, submits_timesheets = $7, holiday_pay = $8, time_off_pay = $9,
			expected_weekly_hours = $10,
			name = CASE WHEN coalesce($11::text, '') = '' THEN name ELSE $11::text END,
			name_set_here = CASE WHEN $11::text IS NULL THEN name_set_here ELSE $11::text <> '' END,
			updated_at = now()
			WHERE id = $1 AND workspace_id = $W RETURNING `+personColumns,
			id, in.ManagerID, in.OvertimeExempt, in.PayrollID, in.Active, in.Timezone, in.SubmitsTimesheets, in.HolidayPay, in.TimeOffPay,
			in.ExpectedWeeklyHours, name))
		if err != nil {
			return fmt.Errorf("update person: %w", err)
		}
		return audit(ctx, tx, actor, "person.update", id, map[string]any{"before": before, "after": out})
	})
	return out, err
}

// checkTimezone refuses a time zone the server doesn't know. Empty is the
// organization's.
func checkTimezone(tz string) error {
	if tz == "" {
		return nil
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return invalidField("timezone", "not an IANA time zone")
	}
	return nil
}

// SetOwnTimezone sets the time zone the actor's own days are cut in. Time in
// a submitted timesheet keeps the days it was submitted with.
func (s *Service) SetOwnTimezone(ctx context.Context, actor Actor, tz string) (Person, error) {
	if err := checkTimezone(tz); err != nil {
		return Person{}, err
	}
	var out Person
	err := s.tx(ctx, actor.ID, func(tx querier) error {
		var err error
		out, err = scanPerson(tx.QueryRow(ctx, `UPDATE people SET timezone = $2, updated_at = now() WHERE id = $1 AND workspace_id = $W RETURNING `+personColumns,
			actor.ID, tz))
		if err != nil {
			return fmt.Errorf("set time zone: %w", err)
		}
		return audit(ctx, tx, actor, "person.timezone", actor.ID, map[string]any{"before": actor.Timezone, "after": tz})
	})
	return out, err
}

// checkManager refuses a manager who doesn't exist or whose own chain of
// managers leads back to the person.
func checkManager(ctx context.Context, q querier, personID, managerID string) error {
	seen := map[string]bool{personID: true}
	for next := managerID; next != ""; {
		if seen[next] {
			return ErrManagerLoop.New("")
		}
		seen[next] = true
		m, err := person(ctx, q, next)
		if err != nil {
			if next == managerID {
				return invalidField("managerId", "no such person")
			}
			return nil // a manager the host named but who never signed in ends the chain
		}
		next = m.ManagerID
	}
	return nil
}

// personNames returns the names of the people with the given ids.
func personNames(ctx context.Context, q querier, ids []string) (map[string]string, error) {
	names := map[string]string{}
	if len(ids) == 0 {
		return names, nil
	}
	rows, err := q.Query(ctx, `SELECT id, name FROM people WHERE id = ANY($1) AND workspace_id = $W`, ids)
	if err != nil {
		return nil, fmt.Errorf("read names: %w", err)
	}
	var id, name string
	if _, err := pgx.ForEachRow(rows, []any{&id, &name}, func() error {
		names[id] = name
		return nil
	}); err != nil {
		return nil, fmt.Errorf("read names: %w", err)
	}
	return names, nil
}
