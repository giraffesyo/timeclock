package clock

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// TeamTimeOff is one person's time off on a day in the team calendar.
type TeamTimeOff struct {
	PersonID   string  `json:"personId" doc:"An opaque calendar key for this person in this workspace, not their directory ID."`
	PersonName string  `json:"personName" doc:"Empty when the only name available is a private email or directory ID."`
	Day        Date    `json:"day" format:"date"`
	TypeName   string  `json:"typeName,omitempty" doc:"Only for people whose time the caller may see."`
	Hours      float64 `json:"hours" doc:"Without a type, the day's total up to 8 hours, which means a full day."`
	Status     string  `json:"status" enum:"approved,pending" doc:"Approved includes time off recorded where no approval is needed."`
}

const maxTeamTimeOffDays = 62

// TeamTimeOff shows who's out across the workspace. Only the caller's own
// time and that of people they manage include types and pending requests;
// an admin sees those details for everyone.
func (s *Service) TeamTimeOff(ctx context.Context, actor Actor, from, to Date) ([]TeamTimeOff, error) {
	if !actor.Active {
		return nil, forbidden("only active people can see the team calendar")
	}
	if to.Before(from) {
		return nil, invalidField("to", "must not be before from")
	}
	if to.DaysSince(from) >= maxTeamTimeOffDays {
		return nil, invalidField("to", fmt.Sprintf("at most %d days in one request", maxTeamTimeOffDays))
	}
	// Hide the type before grouping so even the number of types stays private.
	rows, err := s.pool.Query(ctx, `
		WITH team AS (
			SELECT id, name, email, ($3 OR id = $4 OR id IN `+under("$4")+`) AS details
			FROM people WHERE workspace_id = $W AND active
		), visible AS (
			SELECT id, details, CASE WHEN NOT details AND (trim(name) = id OR lower(trim(name)) = lower(email))
				THEN '' ELSE name END AS name
			FROM team
		)
		SELECT o.person_id, p.name, o.day, CASE WHEN p.details THEN t.name ELSE '' END AS visible_type,
			(CASE WHEN p.details THEN sum(o.hours) ELSE least(sum(o.hours), $5) END)::float8, o.status
		FROM time_off o
		JOIN visible p ON p.id = o.person_id
		JOIN time_off_types t ON t.workspace_id = o.workspace_id AND t.id = o.type_id
		WHERE o.workspace_id = $W AND o.day BETWEEN $1 AND $2
		AND (o.status = 'approved' OR (p.details AND o.status = 'pending'))
		GROUP BY o.person_id, p.name, o.day, p.details, visible_type, o.status
		ORDER BY o.day, lower(p.name), o.person_id, visible_type`,
		from.Time(), to.Time(), actor.Admin, actor.ID, HolidayHours)
	if err != nil {
		return nil, fmt.Errorf("list team time off: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (TeamTimeOff, error) {
		var off TeamTimeOff
		var id string
		var day time.Time
		err := row.Scan(&id, &off.PersonName, &day, &off.TypeName, &off.Hours, &off.Status)
		key := sha256.Sum256([]byte(s.ws.String() + "\x00" + id))
		off.PersonID = hex.EncodeToString(key[:12])
		off.Day = DateFromTime(day)
		return off, err
	})
	if err != nil {
		return nil, fmt.Errorf("list team time off: %w", err)
	}
	return out, nil
}
