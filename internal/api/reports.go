package api

import (
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/parallelworks/foundation/problem"

	"github.com/giraffesyo/timeclock/internal/clock"
)

// payrollRow is one person's line in the payroll report.
type payrollRow struct {
	clock.PeriodSummary
	Ready bool `json:"ready" doc:"The person's time is settled for this period: approved, or submitted when timesheets need no approval. Only ready people are in the export."`
}

type payrollBody struct {
	Period clock.Period `json:"period"`
	Rows   []payrollRow `json:"rows"`
	// NotReady counts the people left out of the export.
	NotReady int `json:"notReady"`
}

type exceptionsBody struct {
	Period     clock.Period      `json:"period"`
	Exceptions []clock.Exception `json:"exceptions"`
}

type csvResponse struct {
	ContentType        string `header:"Content-Type"`
	ContentDisposition string `header:"Content-Disposition"`
	Body               []byte
}

func csvFile(name string, rows [][]string) (*csvResponse, error) {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.WriteAll(rows); err != nil {
		return nil, fmt.Errorf("write csv: %w", err)
	}
	return &csvResponse{
		ContentType:        "text/csv; charset=utf-8",
		ContentDisposition: `attachment; filename="` + name + `"`,
		Body:               buf.Bytes(),
	}, nil
}

func hours(h float64) string { return strconv.FormatFloat(h, 'f', 2, 64) }

// timeOffCSV lays the time off report out a row per person: the hours taken
// of each type that has any, in the workspace's order of types, then what's
// booked after today and what's pending, of every type.
func timeOffCSV(report []clock.TimeOffTotals, types []clock.TimeOffType) [][]string {
	used := map[uuid.UUID]bool{}
	for _, r := range report {
		used[r.TypeID] = true
	}
	header := []string{"person"}
	var columns []uuid.UUID
	for _, t := range types {
		if used[t.ID] {
			columns = append(columns, t.ID)
			header = append(header, t.Name)
		}
	}
	header = append(header, "booked ahead", "pending")
	out := [][]string{header}
	for i := 0; i < len(report); {
		person := report[i].PersonID
		taken := map[uuid.UUID]float64{}
		var booked, pending float64
		row := []string{report[i].PersonName}
		for ; i < len(report) && report[i].PersonID == person; i++ {
			taken[report[i].TypeID] += report[i].Taken
			booked += report[i].Booked
			pending += report[i].Pending
		}
		for _, id := range columns {
			row = append(row, hours(taken[id]))
		}
		out = append(out, append(row, hours(booked), hours(pending)))
	}
	return out
}

// splitName gives a person's name as payroll files want it: everything
// before the last word, and the last word.
func splitName(name string) (first, last string) {
	parts := strings.Fields(name)
	if len(parts) < 2 {
		return name, ""
	}
	return strings.Join(parts[:len(parts)-1], " "), parts[len(parts)-1]
}

func (d Deps) payroll(ctx context.Context, dayParam string) (payrollBody, error) {
	actor, err := d.actor(ctx)
	if err != nil {
		return payrollBody{}, err
	}
	day, err := d.day(ctx, actor.Person, "day", dayParam)
	if err != nil {
		return payrollBody{}, err
	}
	cfg, err := d.clock(ctx).Settings(ctx)
	if err != nil {
		return payrollBody{}, err
	}
	team, err := d.clock(ctx).Payroll(ctx, actor, day)
	if err != nil {
		return payrollBody{}, err
	}
	out := payrollBody{Period: cfg.PeriodOf(day), Rows: []payrollRow{}}
	for _, sum := range team {
		row := payrollRow{PeriodSummary: sum, Ready: sum.Timesheet != nil && sum.Timesheet.Status == clock.StatusApproved}
		if !row.Ready {
			out.NotReady++
		}
		out.Rows = append(out.Rows, row)
	}
	return out, nil
}

func registerReports(a huma.API, d Deps) {
	huma.Register(a, op(http.MethodGet, "/exceptions", "list-exceptions", "What payroll should look at in a pay period", "Reports"),
		func(ctx context.Context, in *struct {
			Day string `query:"day" format:"date" doc:"Any day in the pay period. Defaults to today."`
		}) (*struct{ Body exceptionsBody }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			day, err := d.day(ctx, actor.Person, "day", in.Day)
			if err != nil {
				return nil, err
			}
			cfg, err := d.clock(ctx).Settings(ctx)
			if err != nil {
				return nil, err
			}
			list, err := d.clock(ctx).Exceptions(ctx, actor, day)
			if err != nil {
				return nil, err
			}
			return &struct{ Body exceptionsBody }{exceptionsBody{Period: cfg.PeriodOf(day), Exceptions: orEmpty(list)}}, nil
		})

	huma.Register(a, op(http.MethodGet, "/reports/payroll", "payroll-report", "Everyone's hours for a pay period", "Reports"),
		func(ctx context.Context, in *struct {
			Day string `query:"day" format:"date" doc:"Any day in the pay period. Defaults to today."`
		}) (*struct{ Body payrollBody }, error) {
			out, err := d.payroll(ctx, in.Day)
			if err != nil {
				return nil, err
			}
			return &struct{ Body payrollBody }{out}, nil
		})

	// The columns are the ones Gusto's hours import reads. People whose time
	// isn't settled are left out, so nothing unapproved is paid by accident;
	// the JSON report says who they are.
	huma.Register(a, op(http.MethodGet, "/reports/payroll.csv", "payroll-export", "A pay period's hours as a file for the payroll system", "Reports"),
		func(ctx context.Context, in *struct {
			Day string `query:"day" format:"date" doc:"Any day in the pay period. Defaults to today."`
			All bool   `query:"all" doc:"Include people whose time isn't settled."`
		}) (*csvResponse, error) {
			report, err := d.payroll(ctx, in.Day)
			if err != nil {
				return nil, err
			}
			rows := [][]string{{"last_name", "first_name", "gusto_employee_id", "regular_hours", "overtime_hours", "double_overtime_hours", "holiday_hours", "pto_hours", "sick_hours"}}
			for _, r := range report.Rows {
				if !r.Ready && !in.All {
					continue
				}
				first, last := splitName(r.Person.Name)
				rows = append(rows, []string{last, first, r.Person.PayrollID, hours(r.Regular), hours(r.Overtime), hours(0), hours(r.Holiday), hours(r.Vacation), hours(r.Sick)})
			}
			return csvFile(fmt.Sprintf("payroll-%s-to-%s.csv", report.Period.Start, report.Period.End), rows)
		})

	type projectsBody struct {
		Rows []clock.ProjectHours `json:"rows"`
	}
	// Former employees are left out on request.
	projectReport := func(ctx context.Context, in *formerQuery) ([]clock.ProjectHours, clock.Date, clock.Date, error) {
		actor, err := d.actor(ctx)
		if err != nil {
			return nil, clock.Date{}, clock.Date{}, err
		}
		from, to, err := rangeQuery{From: in.From, To: in.To}.dates()
		if err != nil {
			return nil, from, to, err
		}
		rows, err := d.clock(ctx).ProjectReport(ctx, actor, from, to)
		if err != nil || in.Former {
			return rows, from, to, err
		}
		return slices.DeleteFunc(rows, func(r clock.ProjectHours) bool { return !r.Active }), from, to, nil
	}
	huma.Register(a, op(http.MethodGet, "/reports/projects", "project-report", "Hours by customer, project and person", "Reports"),
		func(ctx context.Context, in *formerQuery) (*struct{ Body projectsBody }, error) {
			rows, _, _, err := projectReport(ctx, in)
			if err != nil {
				return nil, err
			}
			return &struct{ Body projectsBody }{projectsBody{Rows: rows}}, nil
		})

	huma.Register(a, op(http.MethodGet, "/reports/projects.csv", "project-export", "Hours by customer, project and person, as a file", "Reports"),
		func(ctx context.Context, in *formerQuery) (*csvResponse, error) {
			report, from, to, err := projectReport(ctx, in)
			if err != nil {
				return nil, err
			}
			rows := [][]string{{"customer", "project", "code", "billable", "person", "hours"}}
			for _, r := range report {
				rows = append(rows, []string{r.CustomerName, r.ProjectName, r.ProjectCode, strconv.FormatBool(r.Billable), r.PersonName, hours(r.Hours)})
			}
			return csvFile(fmt.Sprintf("projects-%s-to-%s.csv", from, to), rows)
		})

	type timeOffBody struct {
		Rows []clock.TimeOffTotals `json:"rows"`
	}
	// Former employees are left out on request.
	timeOffReport := func(ctx context.Context, in *formerQuery) ([]clock.TimeOffTotals, clock.Date, clock.Date, error) {
		actor, err := d.actor(ctx)
		if err != nil {
			return nil, clock.Date{}, clock.Date{}, err
		}
		from, to, err := rangeQuery{From: in.From, To: in.To}.dates()
		if err != nil {
			return nil, from, to, err
		}
		rows, err := d.clock(ctx).TimeOffReport(ctx, actor, from, to)
		if err != nil || in.Former {
			return rows, from, to, err
		}
		return slices.DeleteFunc(rows, func(r clock.TimeOffTotals) bool { return !r.Active }), from, to, nil
	}
	huma.Register(a, op(http.MethodGet, "/reports/time-off", "time-off-report", "Time off by person and type over a range of days", "Reports"),
		func(ctx context.Context, in *formerQuery) (*struct{ Body timeOffBody }, error) {
			rows, _, _, err := timeOffReport(ctx, in)
			if err != nil {
				return nil, err
			}
			return &struct{ Body timeOffBody }{timeOffBody{Rows: rows}}, nil
		})

	// A row per person and a column per type, as a spreadsheet reads it.
	huma.Register(a, op(http.MethodGet, "/reports/time-off.csv", "time-off-export", "Time off by person and type, as a file", "Reports"),
		func(ctx context.Context, in *formerQuery) (*csvResponse, error) {
			report, from, to, err := timeOffReport(ctx, in)
			if err != nil {
				return nil, err
			}
			types, err := d.clock(ctx).TimeOffTypes(ctx)
			if err != nil {
				return nil, err
			}
			return csvFile(fmt.Sprintf("time-off-%s-to-%s.csv", from, to), timeOffCSV(report, types))
		})

	huma.Register(a, op(http.MethodGet, "/reports/days", "hours-by-day", "Hours by day and project", "Reports"),
		func(ctx context.Context, in *struct {
			From string `query:"from" format:"date" required:"true"`
			To   string `query:"to" format:"date" required:"true"`
			Mine bool   `query:"mine" doc:"Only the caller's own time, rather than everyone's they may see."`
		}) (*struct {
			Body struct {
				Rows []clock.DayProjectHours `json:"rows"`
			}
		}, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			from, to, err := rangeQuery{From: in.From, To: in.To}.dates()
			if err != nil {
				return nil, err
			}
			rows, err := d.clock(ctx).HoursByDayAndProject(ctx, actor, from, to, in.Mine)
			if err != nil {
				return nil, err
			}
			out := &struct {
				Body struct {
					Rows []clock.DayProjectHours `json:"rows"`
				}
			}{}
			out.Body.Rows = orEmpty(rows)
			return out, nil
		})

	// Not /activity: browser privacy filters block that path.
	huma.Register(a, op(http.MethodGet, "/clocked-in", "list-clocked-in", "What people are on now, and their hours today and this week", "Reports"),
		func(ctx context.Context, _ *struct{}) (*struct {
			Body struct {
				People []clock.Activity `json:"people"`
			}
		}, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			list, err := d.clock(ctx).Activity(ctx, actor)
			if err != nil {
				return nil, err
			}
			out := &struct {
				Body struct {
					People []clock.Activity `json:"people"`
				}
			}{}
			out.Body.People = orEmpty(list)
			return out, nil
		})

	huma.Register(a, op(http.MethodGet, "/audit", "list-audit", "Recent changes to payroll data", "Reports"),
		func(ctx context.Context, in *struct {
			Person string `query:"person" doc:"Only changes to this person's time."`
			Before string `query:"before" format:"uuid" doc:"The last entry of the page before: the page goes on from it, to older changes."`
			Until  string `query:"until" format:"date" doc:"Start at the end of this day, in the organization's time zone."`
			Limit  int    `query:"limit" minimum:"1" maximum:"500" default:"100"`
		}) (*struct{ Body auditBody }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			q := clock.AuditQuery{PersonID: in.Person, Limit: in.Limit}
			if in.Before != "" {
				id, err := uuid.Parse(in.Before)
				if err != nil {
					return nil, problem.ValidationFailed(problem.InvalidFormat.AtParameter("query", "before", "must be an entry's id"))
				}
				q.Before = &id
			}
			if in.Until != "" {
				until, err := d.day(ctx, actor.Person, "until", in.Until)
				if err != nil {
					return nil, err
				}
				q.Until = &until
			}
			list, more, err := d.clock(ctx).Audit(ctx, actor, q)
			if err != nil {
				return nil, err
			}
			people, err := d.clock(ctx).AuditPeople(ctx, actor)
			if err != nil {
				return nil, err
			}
			return &struct{ Body auditBody }{auditBody{Entries: orEmpty(list), More: more, People: orEmpty(people)}}, nil
		})
}

type auditBody struct {
	Entries []clock.AuditEntry  `json:"entries"`
	More    bool                `json:"more" doc:"Older changes follow: ask again with before set to the last entry's id."`
	People  []clock.AuditPerson `json:"people" doc:"Everyone the entries can name, to show who each is."`
}
