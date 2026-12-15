package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/parallelworks/foundation/problem"

	"github.com/giraffesyo/timeclock/host"
	"github.com/giraffesyo/timeclock/internal/clock"
	"github.com/giraffesyo/timeclock/internal/ical"
	"github.com/giraffesyo/timeclock/internal/messages"
)

// The days a feed lists, around today: what a subscriber looks back on, and
// ahead to.
const (
	feedPastDays   = 90
	feedFutureDays = 400
)

// feedRefresh is how often subscribers are asked to fetch the feed again.
const feedRefresh = time.Hour

// feedPath is where a feed with this secret is, under the base path.
const feedPath = Prefix + "/calendar/feeds/"

type calendarFeedBody struct {
	clock.CalendarFeedStatus
	Path string `json:"path,omitempty" doc:"The feed's address under the origin, set only when it was just made: it can't be read again."`
}

type icsResponse struct {
	ContentType  string `header:"Content-Type"`
	CacheControl string `header:"Cache-Control"`
	Body         []byte
}

func registerCalendarFeed(a huma.API, d Deps) {
	huma.Register(a, op(http.MethodGet, "/calendar/feed", "get-calendar-feed", "Whether the caller has a calendar feed", "Calendar"),
		func(ctx context.Context, _ *struct{}) (*struct{ Body calendarFeedBody }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			status, err := d.clock(ctx).CalendarFeed(ctx, actor)
			if err != nil {
				return nil, err
			}
			return &struct{ Body calendarFeedBody }{calendarFeedBody{CalendarFeedStatus: status}}, nil
		})

	huma.Register(a, op(http.MethodPost, "/calendar/feed", "create-calendar-feed", "Make the caller a calendar feed listing what they choose, replacing any they had", "Calendar"),
		func(ctx context.Context, in *struct{ Body clock.FeedContents }) (*struct{ Body calendarFeedBody }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			token, status, err := d.clock(ctx).NewCalendarFeed(ctx, actor, in.Body)
			if err != nil {
				return nil, err
			}
			return &struct{ Body calendarFeedBody }{calendarFeedBody{
				CalendarFeedStatus: status,
				Path:               strings.TrimRight(d.BasePath, "/") + feedPath + token + ".ics",
			}}, nil
		})

	huma.Register(a, op(http.MethodPut, "/calendar/feed", "update-calendar-feed", "Change what the caller's calendar feed lists, at the same address", "Calendar"),
		func(ctx context.Context, in *struct{ Body clock.FeedContents }) (*struct{ Body calendarFeedBody }, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			status, err := d.clock(ctx).SetCalendarFeed(ctx, actor, in.Body)
			if err != nil {
				return nil, err
			}
			return &struct{ Body calendarFeedBody }{calendarFeedBody{CalendarFeedStatus: status}}, nil
		})

	huma.Register(a, op(http.MethodDelete, "/calendar/feed", "stop-calendar-feed", "Turn the caller's calendar feed off", "Calendar"),
		func(ctx context.Context, _ *struct{}) (*struct{}, error) {
			actor, err := d.actor(ctx)
			if err != nil {
				return nil, err
			}
			return nil, d.clock(ctx).StopCalendarFeed(ctx, actor)
		})

	// A calendar app fetches this signed out: the secret in the address is
	// who it is for, and which workspace.
	huma.Register(a, op(http.MethodGet, "/calendar/feeds/{file}", "calendar-feed", "A calendar feed, as iCalendar: company holidays, who is out and the subscriber's tracked time, as they chose", "Calendar"),
		func(ctx context.Context, in *struct {
			File string `path:"file" doc:"The feed's secret, then .ics."`
		}) (*icsResponse, error) {
			token, ok := strings.CutSuffix(in.File, ".ics")
			if !ok || token == "" {
				return nil, problem.Status(http.StatusNotFound, "calendar feed not found")
			}
			owner, err := d.Clock.CalendarFeedOwner(ctx, token)
			if err != nil {
				return nil, err
			}
			// Whoever made it has to still be someone here.
			ctx = host.WithWorkspace(WithWorkspace(ctx, owner.Workspace.ID), owner.Workspace.Key)
			hp, err := d.Directory.Person(ctx, owner.PersonID)
			if errors.Is(err, host.ErrNotFound) {
				return nil, problem.Status(http.StatusNotFound, "calendar feed not found")
			}
			if err != nil {
				return nil, problem.Status(http.StatusServiceUnavailable, "the directory is unavailable").WithCause(err)
			}
			s := d.clock(ctx)
			actor, err := s.Sync(ctx, hp)
			if err != nil {
				return nil, err
			}
			if !actor.Active {
				return nil, problem.Status(http.StatusNotFound, "calendar feed not found")
			}
			cfg, err := s.Settings(ctx)
			if err != nil {
				return nil, err
			}
			today := s.TodayFor(cfg, actor.Person)
			from, to := today.AddDays(-feedPastDays), today.AddDays(feedFutureDays)
			var events []ical.Event
			if owner.Contents.Holidays {
				holidays, err := s.Holidays(ctx)
				if err != nil {
					return nil, err
				}
				events = append(events, holidayEvents(holidays, from, to)...)
			}
			if owner.Contents.TimeOff {
				absences, err := s.Absences(ctx, from, to)
				if err != nil {
					return nil, err
				}
				events = append(events, absenceEvents(absences, actor.ID)...)
			}
			if owner.Contents.TrackedTime {
				entries, err := s.Entries(ctx, actor, actor.ID, from, to)
				if err != nil {
					return nil, err
				}
				projects, err := s.Projects(ctx, true)
				if err != nil {
					return nil, err
				}
				events = append(events, entryEvents(entries, projects, time.Now())...)
			}
			workspace := owner.Workspace.Name
			if workspace == "" {
				workspace = messages.T("invite.defaultWorkspace", nil)
			}
			cal := ical.Calendar{
				Name:        messages.T("feed.name", messages.Args{"workspace": workspace}),
				Description: messages.T("feed.description", nil),
				Refresh:     feedRefresh,
				Events:      events,
			}
			return &icsResponse{
				ContentType:  "text/calendar; charset=utf-8",
				CacheControl: "private, max-age=300",
				Body:         ical.Encode(cal, time.Now()),
			}, nil
		})
}

// entryEvents is each stretch of tracked or planned time, named by its
// project, with its description as the event's. A running clock runs to now.
func entryEvents(entries []clock.Entry, projects []clock.Project, now time.Time) []ical.Event {
	names := map[uuid.UUID]string{}
	for _, p := range projects {
		names[p.ID] = p.Name
		if p.CustomerName != "" {
			names[p.ID] = p.CustomerName + " / " + p.Name
		}
	}
	out := make([]ical.Event, 0, len(entries))
	for _, e := range entries {
		var title string
		if e.ProjectID != nil {
			title = names[*e.ProjectID]
		}
		note := strings.TrimSpace(e.Note)
		if title == "" {
			title, note = note, ""
		}
		if title == "" {
			title = messages.T("feed.tracked", nil)
		}
		end := now
		if e.EndedAt != nil {
			end = *e.EndedAt
		} else {
			title = messages.T("feed.running", messages.Args{"title": title})
		}
		out = append(out, ical.Event{
			UID: "entry-" + e.ID.String() + "@timeclock", Summary: title, Description: note,
			Start: e.StartedAt, End: end, Timed: true,
		})
	}
	return out
}

// holidayEvents is each holiday's runs of days in from..to.
func holidayEvents(holidays []clock.Holiday, from, to clock.Date) []ical.Event {
	var out []ical.Event
	for _, h := range holidays {
		var days []clock.HolidayDay
		for _, day := range h.Days {
			if !day.Day.Before(from) && !day.Day.After(to) {
				days = append(days, day)
			}
		}
		for _, run := range runs(days, func(a, b clock.HolidayDay) bool { return true }) {
			start, end := run[0].Day, run[len(run)-1].Day
			out = append(out, ical.Event{
				UID:     "holiday-" + h.ID.String() + "-" + start.String() + "@timeclock",
				Summary: h.Name,
				Start:   start.Time(), End: end.Time(),
			})
		}
	}
	return out
}

// maxTimedAbsence is the most time away on a day that shows at its times;
// more is shown as the whole day.
const maxTimedAbsence = 8 * time.Hour

// window is a stretch of a day someone is out.
type window struct{ start, end time.Time }

// merged is windows, joined where they overlap or touch, in order.
func merged(windows []window) []window {
	sort.Slice(windows, func(i, j int) bool { return windows[i].start.Before(windows[j].start) })
	var out []window
	for _, w := range windows {
		if n := len(out); n > 0 && !w.start.After(out[n-1].end) {
			if w.end.After(out[n-1].end) {
				out[n-1].end = w.end
			}
			continue
		}
		out = append(out, w)
	}
	return out
}

// absenceEvents is who is out. A day whose time off all has times, and
// that's away no more than maxTimedAbsence, is an event at those times; other
// days are the whole day, a run of days to an event. The subscriber's own say
// their type, as the workspace names it; anyone else's only that they are
// out, adding up their time off on a day.
func absenceEvents(absences []clock.Absence, self string) []ical.Event {
	type key struct{ person, kind string }
	type out struct {
		name, kind string
		days       map[clock.Date]float64
		windows    map[clock.Date][]window
		// untimed is the days with time off that has no times.
		untimed map[clock.Date]bool
	}
	byKey := map[key]*out{}
	var keys []key
	for _, a := range absences {
		k := key{person: a.PersonID}
		if a.PersonID == self {
			k.kind = a.TypeID.String()
		}
		o, ok := byKey[k]
		if !ok {
			o = &out{name: a.PersonName, days: map[clock.Date]float64{}, windows: map[clock.Date][]window{}, untimed: map[clock.Date]bool{}}
			if k.kind != "" {
				o.kind = a.TypeName
			}
			byKey[k] = o
			keys = append(keys, k)
		}
		o.days[a.Day] = min(o.days[a.Day]+a.Hours, 24)
		if a.Start.IsZero() {
			o.untimed[a.Day] = true
		} else {
			o.windows[a.Day] = append(o.windows[a.Day], window{a.Start, a.End})
		}
	}
	var events []ical.Event
	for _, k := range keys {
		o := byKey[k]
		title := o.kind
		if title == "" {
			title = messages.T("feed.out", messages.Args{"name": o.name})
		}
		days := make([]clock.HolidayDay, 0, len(o.days))
		for day, hours := range o.days {
			days = append(days, clock.HolidayDay{Day: day, Hours: hours})
		}
		sort.Slice(days, func(i, j int) bool { return days[i].Day.Before(days[j].Day) })
		allDay := days[:0]
		for _, day := range days {
			windows := merged(o.windows[day.Day])
			var away time.Duration
			for _, w := range windows {
				away += w.end.Sub(w.start)
			}
			if o.untimed[day.Day] || away > maxTimedAbsence {
				allDay = append(allDay, day)
				continue
			}
			for _, w := range windows {
				id := sha256.Sum256([]byte(k.person + "\x00" + k.kind + "\x00" + w.start.UTC().Format(time.RFC3339)))
				events = append(events, ical.Event{
					UID:     "out-" + hex.EncodeToString(id[:12]) + "@timeclock",
					Summary: title,
					Start:   w.start, End: w.end, Timed: true,
				})
			}
		}
		// Full days read alike whatever their hours, as a day of nine hours away does.
		full := func(d clock.HolidayDay) bool { return d.Hours >= clock.HolidayHours }
		for _, run := range runs(allDay, func(a, b clock.HolidayDay) bool { return a.Hours == b.Hours || full(a) && full(b) }) {
			start, end := run[0].Day, run[len(run)-1].Day
			summary := title
			if h := run[0].Hours; h < clock.HolidayHours {
				summary = messages.T("feed.partial", messages.Args{"title": title, "hours": strconv.FormatFloat(h, 'f', -1, 64)})
			}
			// Opaque, so the raw feed doesn't say what kind of time off it is.
			id := sha256.Sum256([]byte(k.person + "\x00" + k.kind + "\x00" + start.String()))
			events = append(events, ical.Event{
				UID:     "out-" + hex.EncodeToString(id[:12]) + "@timeclock",
				Summary: summary,
				Start:   start.Time(), End: end.Time(),
			})
		}
	}
	return events
}

// runs splits days, in order, into runs of consecutive days that belong
// together.
func runs(days []clock.HolidayDay, together func(a, b clock.HolidayDay) bool) [][]clock.HolidayDay {
	var out [][]clock.HolidayDay
	for i, day := range days {
		if i > 0 {
			prev := days[i-1]
			if prev.Day.AddDays(1) == day.Day && together(prev, day) {
				out[len(out)-1] = append(out[len(out)-1], day)
				continue
			}
		}
		out = append(out, []clock.HolidayDay{day})
	}
	return out
}
