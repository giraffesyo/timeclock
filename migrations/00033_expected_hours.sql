-- +goose Up
-- Hours a week people are expected to account for, worked or off: the
-- workspace's default (0, off, until an admin sets it) and each person's own
-- (null follows the workspace; 0 expects none). A pay period that ended short
-- of them is flagged.
ALTER TABLE settings ADD COLUMN expected_weekly_hours numeric(5, 2) NOT NULL DEFAULT 0
    CHECK (expected_weekly_hours >= 0 AND expected_weekly_hours <= 168);
ALTER TABLE people ADD COLUMN expected_weekly_hours numeric(5, 2)
    CHECK (expected_weekly_hours >= 0 AND expected_weekly_hours <= 168);

-- +goose Down
ALTER TABLE people DROP COLUMN expected_weekly_hours;
ALTER TABLE settings DROP COLUMN expected_weekly_hours;
