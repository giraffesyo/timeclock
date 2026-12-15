package clock

import (
	"time"

	"github.com/google/uuid"
)

// Settings is how the organization runs payroll.
type Settings struct {
	Timezone            string      `json:"timezone" doc:"IANA time zone that days and workweeks are cut in for everyone who hasn't set their own." example:"America/Chicago"`
	PayCycle            PayCycle    `json:"payCycle" enum:"weekly,biweekly,semimonthly,monthly"`
	CycleAnchor         Date        `json:"cycleAnchor" format:"date" doc:"The first day of some weekly or biweekly pay period."`
	WeekStart           int         `json:"weekStart" minimum:"0" maximum:"6" doc:"The day the workweek starts, for overtime: 0 is Sunday."`
	OvertimeWeeklyHours float64     `json:"overtimeWeeklyHours" minimum:"0" maximum:"168" doc:"Hours in a workweek beyond which time is overtime. 0 turns overtime off."`
	ExpectedWeeklyHours float64     `json:"expectedWeeklyHours" minimum:"0" maximum:"168" doc:"Hours a week people are expected to account for, worked or off, unless set otherwise for them. A pay period that ended more than half an hour short of them is flagged. 0 turns this off."`
	SubmitTimesheets    bool        `json:"submitTimesheets" doc:"People submit a timesheet each pay period, unless set otherwise for them. Someone who doesn't tracks time for reports only, and is left out of payroll."`
	HolidayPay          bool        `json:"holidayPay" doc:"People are paid for company holidays, unless set otherwise for them."`
	TimeOffPay          bool        `json:"timeOffPay" doc:"The time off people record is paid, as vacation (PTO) or sick time, unless set otherwise for them. Without it, time off is tracked but not paid."`
	ApproveTimesheets   bool        `json:"approveTimesheets" doc:"A submitted timesheet waits for the person's manager or an admin."`
	ApproveTimeOff      bool        `json:"approveTimeOff" doc:"Time off waits for the person's manager or an admin."`
	RequireDescription  bool        `json:"requireDescription" doc:"Every time entry has a description."`
	RequireProject      bool        `json:"requireProject" doc:"Every time entry names a project."`
	LongEntryHours      float64     `json:"longEntryHours" exclusiveMinimum:"0" maximum:"24" doc:"An entry or a running clock longer than this is an exception."`
	PlannedTime         PlannedTime `json:"plannedTime" enum:"off,today,year" doc:"How far ahead entries may be recorded: off, up to now; today, up to the end of the person's day; year, up to a year out. Planned time counts toward hours, overtime and payroll only as it passes, and a timesheet can't be submitted while its period still has some."`
}

// PlannedTime is how far ahead of now finished time may be recorded.
type PlannedTime string

// How far ahead time may be planned.
const (
	PlannedOff   PlannedTime = "off"   // up to now
	PlannedToday PlannedTime = "today" // up to the end of the person's day
	PlannedYear  PlannedTime = "year"  // up to a year out
)

// Location is the settings' time zone.
func (s Settings) Location() *time.Location {
	loc, err := time.LoadLocation(s.Timezone)
	if err != nil {
		return time.UTC
	}
	return loc
}

// LocationOf is the time zone a person's days and workweeks are cut in:
// their own, or the organization's when they have none.
func (s Settings) LocationOf(p Person) *time.Location {
	if p.Timezone != "" {
		if loc, err := time.LoadLocation(p.Timezone); err == nil {
			return loc
		}
	}
	return s.Location()
}

// Overtime is the settings' overtime rule for a person.
func (s Settings) Overtime(exempt bool) OvertimeRule {
	rule := OvertimeRule{WeekStart: time.Weekday(s.WeekStart)}
	if !exempt {
		rule.Weekly = time.Duration(s.OvertimeWeeklyHours * float64(time.Hour))
	}
	return rule
}

// PeriodOf is the pay period a day falls in.
func (s Settings) PeriodOf(d Date) Period { return PeriodContaining(s.PayCycle, s.CycleAnchor, d) }

// Person is someone who tracks time.
type Person struct {
	ID                 string `json:"id"`
	Name               string `json:"name"`
	Email              string `json:"email"`
	AvatarURL          string `json:"avatarUrl"`
	Timezone           string `json:"timezone" doc:"The IANA time zone their days and workweeks are cut in; empty uses the organization's." example:"America/Los_Angeles"`
	ManagerID          string `json:"managerId" doc:"Who approves this person's time; empty when no one is assigned."`
	ManagerOverrideID  string `json:"managerOverrideId" doc:"The local manager override; empty follows the directory."`
	DirectoryManagerID string `json:"directoryManagerId" doc:"The manager supplied by the host directory, used when no local override is set."`
	OvertimeExempt     bool   `json:"overtimeExempt"`
	PayrollID          string `json:"payrollId" doc:"The person's id in the payroll system, for the export."`
	Active             bool   `json:"active"`
	// SubmitsTimesheets is what applies: their own choice, or else the workspace's.
	SubmitsTimesheets bool `json:"submitsTimesheets" doc:"They submit timesheets and are in payroll. Without, their time is for reports only."`
	// Admin runs payroll and manages Timeclock: the host says so (HostAdmin),
	// or an admin granted it here.
	Admin     bool `json:"admin" doc:"Runs payroll and manages Timeclock."`
	HostAdmin bool `json:"hostAdmin" doc:"The host application makes them an admin; only the host can take that away."`
	// SubmitsTimesheetsOverride is their own choice; nil follows the workspace.
	SubmitsTimesheetsOverride *bool `json:"submitsTimesheetsOverride" nullable:"true" doc:"Set for this person; null follows the workspace's setting."`
	// HolidayPay is what applies: their own choice, or else the workspace's.
	HolidayPay bool `json:"holidayPay" doc:"They are paid for company holidays."`
	// HolidayPayOverride is their own choice; nil follows the workspace.
	HolidayPayOverride *bool `json:"holidayPayOverride" nullable:"true" doc:"Set for this person; null follows the workspace's holiday pay."`
	// TimeOffPay is what applies: their own choice, or else the workspace's.
	TimeOffPay bool `json:"timeOffPay" doc:"The time off they record is paid. Without, it is tracked but not paid."`
	// TimeOffPayOverride is their own choice; nil follows the workspace.
	TimeOffPayOverride *bool `json:"timeOffPayOverride" nullable:"true" doc:"Set for this person; null follows the workspace's time off pay."`
	// Employment is when they worked here, a stint each, earliest first.
	Employment []EmploymentPeriod `json:"employment" nullable:"false" doc:"When they worked here, earliest first: a stint each, so someone who left and came back has two. Company holidays pay them inside a stint, and expected hours and timesheets apply in one. Empty when not set: they're treated as employed while active."`
	// ExpectedWeeklyHours is what applies: their own, or else the workspace's.
	ExpectedWeeklyHours float64 `json:"expectedWeeklyHours" doc:"Hours a week they're expected to account for, worked or off. 0 expects none."`
	// ExpectedWeeklyHoursOverride is their own; nil follows the workspace.
	ExpectedWeeklyHoursOverride *float64 `json:"expectedWeeklyHoursOverride" nullable:"true" doc:"Set for this person; null follows the workspace's expected hours."`
	// NameSetHere means an admin set their name in Timeclock.
	NameSetHere bool `json:"nameSetHere" doc:"An admin set their name in Timeclock, so the host's directory doesn't replace it."`
}

// EmploymentPeriod is one stint working here.
type EmploymentPeriod struct {
	Started Date  `json:"started" format:"date" doc:"Their first day of the stint."`
	LastDay *Date `json:"lastDay,omitempty" nullable:"true" format:"date" doc:"Their last day of the stint. Absent or null while it's still going."`
}

// Employed reports whether the person worked here on d: inside one of their
// stints. A stint without a last day counts only while they're active, so
// someone deactivated without one isn't paid on and on. Someone with no
// stints counts as employed whenever they're active.
func (p Person) Employed(d Date) bool {
	if len(p.Employment) == 0 {
		return p.Active
	}
	for _, e := range p.Employment {
		if d.Before(e.Started) {
			continue
		}
		if e.LastDay == nil && p.Active || e.LastDay != nil && !d.After(*e.LastDay) {
			return true
		}
	}
	return false
}

// EmployedDuring reports whether the person worked here on any day of period.
func (p Person) EmployedDuring(period Period) bool {
	for _, d := range period.Days() {
		if p.Employed(d) {
			return true
		}
	}
	return false
}

// Actor is the person making a request.
type Actor struct {
	Person
	// Admin runs payroll.
	Admin bool
	// Auditor reads the audit log, as the host says; apart from Admin.
	Auditor bool
}

// Customer is who work is done for.
type Customer struct {
	ID       uuid.UUID `json:"id"`
	Name     string    `json:"name"`
	Archived bool      `json:"archived"`
}

// Project is a body of work that time is tagged with: for a customer, or
// internal when it has none.
type Project struct {
	ID           uuid.UUID  `json:"id"`
	CustomerID   *uuid.UUID `json:"customerId,omitempty" doc:"Absent for internal work."`
	CustomerName string     `json:"customerName" doc:"Empty for internal work."`
	Name         string     `json:"name"`
	Code         string     `json:"code" doc:"A charge code or contract number."`
	Billable     bool       `json:"billable"`
	Archived     bool       `json:"archived" doc:"The project itself is archived."`
	// CustomerArchived means the project takes no new time either way.
	CustomerArchived bool `json:"customerArchived"`
}

// Entry is a stretch of work.
type Entry struct {
	ID        uuid.UUID  `json:"id"`
	PersonID  string     `json:"personId"`
	ProjectID *uuid.UUID `json:"projectId,omitempty"`
	StartedAt time.Time  `json:"startedAt"`
	EndedAt   *time.Time `json:"endedAt,omitempty" doc:"Absent while the clock is running."`
	Note      string     `json:"note"`
	Source    string     `json:"source" enum:"clock,manual,toggl"`
	Locked    bool       `json:"locked" doc:"In a submitted or approved timesheet, so it can't change."`
}

// How time off is paid: vacation is paid as PTO. Separate is paid outside the
// payroll export, such as leave under a payroll policy of its own: tracked,
// and in neither PTO nor sick.
const (
	Vacation = "vacation"
	Sick     = "sick"
	Separate = "separate"
)

// The states of time off and timesheets.
const (
	StatusPending   = "pending"
	StatusSubmitted = "submitted"
	StatusApproved  = "approved"
	StatusRejected  = "rejected"
)

// TimeOffType is a kind of time off a workspace offers, such as Vacation or
// Health day, paid as vacation (PTO), as sick time, or outside the export.
type TimeOffType struct {
	ID       uuid.UUID `json:"id"`
	Name     string    `json:"name"`
	PaysAs   string    `json:"paysAs" enum:"vacation,sick,separate" doc:"How payroll pays it: vacation is PTO; separate is paid outside the payroll export, so it's in neither PTO nor sick."`
	Archived bool      `json:"archived" doc:"No new time off is recorded as it; what was keeps its name."`
	Used     bool      `json:"used" doc:"Time off of this type is recorded, so how it's paid can't change."`
}

// TimeOff is time off of one type on one day.
type TimeOff struct {
	ID       uuid.UUID `json:"id"`
	PersonID string    `json:"personId"`
	TypeID   uuid.UUID `json:"typeId"`
	TypeName string    `json:"typeName" doc:"Its type's name, as the workspace names it."`
	// Kind is how it is paid, its type's.
	Kind  string  `json:"kind" enum:"vacation,sick,separate" doc:"How payroll pays it, as its type says: vacation is PTO; separate is outside the payroll export."`
	Day   Date    `json:"day" format:"date"`
	Hours float64 `json:"hours"`
	// StartTime and EndTime are when on the day it is taken, in the person's
	// time zone; both empty for the whole day, or hours given without a time.
	StartTime string `json:"startTime,omitempty" doc:"When on its day it starts, HH:MM in the person's time zone. Absent for the whole day, or hours recorded without a time."`
	EndTime   string `json:"endTime,omitempty" doc:"When on its day it ends, HH:MM in the person's time zone. Absent when startTime is."`
	Note      string `json:"note"`
	Status    string `json:"status" enum:"pending,approved,rejected" doc:"Approved with no decidedBy is recorded where no approval is needed: it counts, and no one has approved it."`
	// DecidedBy is who approved or rejected it; empty while pending, and
	// for time off recorded where no approval is needed until someone
	// approves it anyway.
	DecidedBy     string     `json:"decidedBy,omitempty"`
	DecidedByName string     `json:"decidedByName,omitempty"`
	DecidedAt     *time.Time `json:"decidedAt,omitempty"`
	DecisionNote  string     `json:"decisionNote,omitempty"`
	Locked        bool       `json:"locked" doc:"Its day is in a submitted or approved timesheet, so it can't be removed."`
}

// Holiday is a company holiday: a name and the observed days it covers,
// each with the hours it pays.
type Holiday struct {
	ID   uuid.UUID    `json:"id"`
	Name string       `json:"name"`
	Days []HolidayDay `json:"days"`
}

// HolidayDay is one observed day of a holiday.
type HolidayDay struct {
	Day   Date    `json:"day" format:"date"`
	Hours float64 `json:"hours" doc:"Paid hours on the day."`
}

// Timesheet is a person's statement that a pay period's time is complete.
type Timesheet struct {
	ID            uuid.UUID  `json:"id"`
	PersonID      string     `json:"personId"`
	Period        Period     `json:"period"`
	Status        string     `json:"status" enum:"submitted,approved,rejected"`
	SubmittedAt   time.Time  `json:"submittedAt"`
	DecidedBy     string     `json:"decidedBy,omitempty" doc:"Who approved it or sent it back; the person themselves when they took it back."`
	DecidedByName string     `json:"decidedByName,omitempty"`
	DecidedAt     *time.Time `json:"decidedAt,omitempty"`
	DecisionNote  string     `json:"decisionNote,omitempty"`
}

// DaySummary is one day of a person's pay period, in hours.
type DaySummary struct {
	Day      Date    `json:"day" format:"date"`
	Regular  float64 `json:"regular"`
	Overtime float64 `json:"overtime"`
	Vacation float64 `json:"vacation"`
	Sick     float64 `json:"sick"`
	Holiday  float64 `json:"holiday" doc:"Paid company holiday hours: not time worked, so never overtime."`
	// UnpaidTimeOff is time off that counts but isn't paid: they have no time off pay.
	UnpaidTimeOff float64 `json:"unpaidTimeOff" doc:"Hours of time off recorded for someone without time off pay: tracked, not paid, and not in Vacation or Sick."`
	// SeparateTimeOff is time off of a type paid outside the payroll export.
	SeparateTimeOff float64 `json:"separateTimeOff" doc:"Hours of time off of a type paid outside the payroll export: tracked, and not in Vacation or Sick."`
	// HolidayName names the company holiday on the day, paid or not.
	HolidayName string `json:"holidayName,omitempty" doc:"The company holiday on this day."`
}

// PeriodSummary is a person's pay period: what payroll pays from.
type PeriodSummary struct {
	Person   Person       `json:"person"`
	Period   Period       `json:"period"`
	Days     []DaySummary `json:"days"`
	Regular  float64      `json:"regular"`
	Overtime float64      `json:"overtime"`
	Vacation float64      `json:"vacation" doc:"Hours of time off paid as vacation (PTO), approved or needing no approval."`
	Sick     float64      `json:"sick" doc:"Hours of time off paid as sick time, approved or needing no approval."`
	Holiday  float64      `json:"holiday" doc:"Paid company holiday hours."`
	// UnpaidTimeOff is time off that counts but isn't paid: they have no time off pay.
	UnpaidTimeOff float64 `json:"unpaidTimeOff" doc:"Hours of time off recorded for someone without time off pay: tracked, not paid, and not in Vacation or Sick."`
	// SeparateTimeOff is time off of a type paid outside the payroll export.
	SeparateTimeOff float64 `json:"separateTimeOff" doc:"Hours of time off of a type paid outside the payroll export: tracked, and not in Vacation or Sick."`
	// PendingTimeOff is hours of time off still waiting for a decision,
	// which are not in Vacation or Sick.
	PendingTimeOff float64    `json:"pendingTimeOff"`
	Running        bool       `json:"running" doc:"A clock is running; its time isn't counted until it stops."`
	Timesheet      *Timesheet `json:"timesheet,omitempty" doc:"Absent until the person submits."`
	// ExpectedHours is what they're expected to account for in the period.
	ExpectedHours float64 `json:"expectedHours" doc:"Hours they're expected to account for in the period, worked or off: a fifth of their weekly expected hours each weekday they're employed, less what a company holiday pays that day. 0 when none are expected."`
	// ShortHours is how far an ended period fell short of ExpectedHours.
	ShortHours float64 `json:"shortHours" doc:"How far the period fell short of the expected hours, counting time worked and every kind of time off, pending included. Only for a period that has ended, and only past half an hour; otherwise 0."`
}

// The kinds of exception.
const (
	ExceptionClockRunning     = "clock_running"     // a clock has run past the long-entry limit
	ExceptionLongEntry        = "long_entry"        // an entry is longer than the limit
	ExceptionNotSubmitted     = "not_submitted"     // the period ended without a timesheet
	ExceptionAwaitingApproval = "awaiting_approval" // a timesheet for an ended period is undecided
	ExceptionRejected         = "rejected"          // a timesheet was sent back and not resubmitted
	ExceptionTimeOffPending   = "time_off_pending"  // time off in the period is undecided
	ExceptionNoTime           = "no_time"           // the period ended with nothing recorded
	ExceptionShortHours       = "short_hours"       // the period ended short of the expected hours
)

// Exception is something in a pay period that payroll should look at before
// paying from it.
type Exception struct {
	Kind       string     `json:"kind" enum:"clock_running,long_entry,not_submitted,awaiting_approval,rejected,time_off_pending,no_time,short_hours"`
	PersonID   string     `json:"personId"`
	PersonName string     `json:"personName"`
	Day        *Date      `json:"day,omitempty" format:"date"`
	EntryID    *uuid.UUID `json:"entryId,omitempty"`
	Hours      float64    `json:"hours,omitempty" doc:"The hours the exception is about: the entry's length, the pending time off, or how far short of the expected hours the period fell."`
}

// Activity is what one person is doing now and how much they have tracked.
type Activity struct {
	Person  Person  `json:"person"`
	Running *Entry  `json:"running,omitempty" doc:"Their running clock."`
	Today   float64 `json:"today" doc:"Hours today, with the running clock up to now."`
	Week    float64 `json:"week" doc:"Hours this workweek, with the running clock up to now."`
}

// DayProjectHours is time on one project on one day, with a running clock
// counted up to now.
type DayProjectHours struct {
	Day       Date    `json:"day" format:"date"`
	ProjectID string  `json:"projectId" doc:"Empty for time with no project."`
	Hours     float64 `json:"hours"`
}

// ProjectHours is time on one project by one person, for the project report.
type ProjectHours struct {
	CustomerName string  `json:"customerName"`
	ProjectID    string  `json:"projectId" doc:"Empty for time with no project."`
	ProjectName  string  `json:"projectName"`
	ProjectCode  string  `json:"projectCode"`
	Billable     bool    `json:"billable"`
	PersonID     string  `json:"personId"`
	PersonName   string  `json:"personName"`
	Active       bool    `json:"active" doc:"Someone no longer active still shows for the time they recorded."`
	Hours        float64 `json:"hours"`
}
