package clock

import (
	"context"
	"fmt"
	"strings"
)

// FormerPersonInput is someone who has left, added to keep their history.
type FormerPersonInput struct {
	Name      string `json:"name" minLength:"1" maxLength:"120"`
	Email      string             `json:"email" minLength:"3" maxLength:"254" doc:"Their work email. People are matched by it, such as to their time in Toggl."`
	Employment []EmploymentPeriod `json:"employment,omitempty" nullable:"true" maxItems:"50" doc:"When they worked here, when known: a stint each, so company holidays pay them inside one. A stint without a last day counts only while someone is active, so give each a last day."`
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
	employment, err := checkEmployment(in.Employment)
	if err != nil {
		return Person{}, err
	}
	var out Person
	err = s.tx(ctx, email, func(tx querier) error {
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM people WHERE workspace_id = $W AND (id = $1 OR lower(email) = $1))`, email).Scan(&taken); err != nil {
			return fmt.Errorf("check people: %w", err)
		}
		if taken {
			return ErrPersonExists.Newf("%s is already in People", email)
		}
		_, err := tx.Exec(ctx, `INSERT INTO people (id, workspace_id, name, email, active) VALUES ($1, $W, $2, $1, false)`, email, name)
		if isUniqueViolation(err) {
			return ErrPersonExists.Newf("%s is already in People", email)
		}
		if err != nil {
			return fmt.Errorf("add person: %w", err)
		}
		if err := setEmployment(ctx, tx, email, employment); err != nil {
			return err
		}
		if out, err = person(ctx, tx, email); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "person.add_former", out.ID, out)
	})
	return out, err
}
