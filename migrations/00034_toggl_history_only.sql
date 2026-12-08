-- +goose Up
-- A Toggl user deactivated in Toggl can be matched too, to import the time
-- they recorded: their match only imports. Nothing is ever sent to Toggl for
-- them, and their time in Timeclock is never offered to Toggl as new.
ALTER TABLE toggl_people ADD COLUMN history_only boolean NOT NULL DEFAULT false;

-- +goose Down
DELETE FROM toggl_people WHERE history_only;
ALTER TABLE toggl_people DROP COLUMN history_only;
