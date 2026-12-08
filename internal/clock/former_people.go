package clock

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// FormerPersonInput is someone who has left, added to keep their history.
type FormerPersonInput struct {
	Name      string `json:"name" minLength:"1" maxLength:"120"`
	Email     string `json:"email" minLength:"3" maxLength:"254" doc:"Their work email. People are matched by it, such as to their time in Toggl."`
	StartDate *Date  `json:"startDate,omitempty" nullable:"true" format:"date" doc:"Their first day, when known."`
}

// AddFormerPerson adds someone who has left and isn't in the host's
// directory, to keep the time and time off they recorded. They are inactive
// from the start, so they're left out of payroll, Team and exceptions, and
// still show in reports for what they recorded. They're keyed by their email,
// as a host that keys people by email would, so if they ever sign in again
// through such a host their history is theirs.
func (s *Service) AddFormerPerson(ctx context.Context, actor Actor, in FormerPersonInput) (Person, error) {
	if !actor.Admin {
		return Person{}, forbidden("only an admin adds people")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return Person{}, requiredField("name")
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if at := strings.Index(email, "@"); at < 1 || at == len(email)-1 || strings.Count(email, "@") != 1 || strings.ContainsAny(email, " \t\r\n") {
		return Person{}, invalidField("email", "enter an email address")
	}
	var start *time.Time
	if in.StartDate != nil {
		t := in.StartDate.Time()
		start = &t
	}
	var out Person
	err := s.tx(ctx, email, func(tx querier) error {
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM people WHERE workspace_id = $W AND (id = $1 OR lower(email) = $1))`, email).Scan(&taken); err != nil {
			return fmt.Errorf("check people: %w", err)
		}
		if taken {
			return ErrPersonExists.Newf("%s is already in People", email)
		}
		var err error
		out, err = scanPerson(tx.QueryRow(ctx, `INSERT INTO people (id, workspace_id, name, email, active, start_date)
			VALUES ($1, $W, $2, $1, false, $3) RETURNING `+personColumns, email, name, start))
		if isUniqueViolation(err) {
			return ErrPersonExists.Newf("%s is already in People", email)
		}
		if err != nil {
			return fmt.Errorf("add person: %w", err)
		}
		return audit(ctx, tx, actor, "person.add_former", out.ID, out)
	})
	return out, err
}
