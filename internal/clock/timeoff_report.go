package clock

import (
	"context"
	"fmt"
	"math"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// TimeOffTotals is one person's time off of one type over a run of days.
type TimeOffTotals struct {
	PersonID   string    `json:"personId"`
	PersonName string    `json:"personName"`
	Active     bool      `json:"active" doc:"Someone no longer active still shows for the time off they took."`
	TypeID     uuid.UUID `json:"typeId"`
	TypeName   string    `json:"typeName"`
	Kind       string    `json:"kind" enum:"vacation,sick,separate" doc:"How payroll pays the type: vacation is PTO; separate is outside the payroll export."`
	Taken      float64   `json:"taken" doc:"Hours approved, or recorded where no approval is needed, on days up to today."`
	Booked     float64   `json:"booked" doc:"Hours approved on days after today."`
	Pending    float64   `json:"pending" doc:"Hours waiting for a decision."`
}

// TimeOffReport adds up the time off on the days from..to by person and
// type, for the people whose time actor may see, apart from what was
// rejected. Only people with time off in the range are listed, former ones
// too.
func (s *Service) TimeOffReport(ctx context.Context, actor Actor, from, to Date) ([]TimeOffTotals, error) {
	if to.Before(from) {
		return nil, invalidField("to", "must not be before from")
	}
	cfg, err := s.Settings(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
		SELECT o.person_id, pe.name, pe.active, o.type_id, t.name, t.pays_as,
			coalesce(sum(o.hours) FILTER (WHERE o.status = 'approved' AND o.day <= $3), 0)::float8,
			coalesce(sum(o.hours) FILTER (WHERE o.status = 'approved' AND o.day > $3), 0)::float8,
			coalesce(sum(o.hours) FILTER (WHERE o.status = 'pending'), 0)::float8
		FROM time_off o
		JOIN people pe ON pe.workspace_id = o.workspace_id AND pe.id = o.person_id
		JOIN time_off_types t ON t.workspace_id = o.workspace_id AND t.id = o.type_id
		WHERE o.workspace_id = $W AND o.day BETWEEN $1 AND $2 AND o.status <> 'rejected'
		AND ($4 OR pe.id = $5 OR (CASE WHEN pe.manager_id <> '' THEN pe.manager_id ELSE pe.host_manager_id END) = $5)
		GROUP BY o.person_id, pe.name, pe.active, o.type_id, t.name, t.pays_as, t.position, t.created_at
		ORDER BY lower(pe.name), o.person_id, t.position, t.created_at, o.type_id`,
		from.Time(), to.Time(), s.Today(cfg).Time(), actor.Admin, actor.ID)
	if err != nil {
		return nil, fmt.Errorf("time off report: %w", err)
	}
	out := []TimeOffTotals{}
	var r TimeOffTotals
	if _, err := pgx.ForEachRow(rows, []any{&r.PersonID, &r.PersonName, &r.Active, &r.TypeID, &r.TypeName, &r.Kind, &r.Taken, &r.Booked, &r.Pending}, func() error {
		r.Taken, r.Booked, r.Pending = roundHours(r.Taken), roundHours(r.Booked), roundHours(r.Pending)
		out = append(out, r)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("time off report: %w", err)
	}
	return out, nil
}

func roundHours(h float64) float64 { return math.Round(h*100) / 100 }
