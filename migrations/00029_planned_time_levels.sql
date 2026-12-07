-- +goose Up
-- Planned time becomes a level: off, later the same day, or up to a year out.
ALTER TABLE settings ADD COLUMN planned_time text NOT NULL DEFAULT 'off'
    CHECK (planned_time IN ('off', 'today', 'year'));
UPDATE settings SET planned_time = 'year' WHERE allow_planned_time;
ALTER TABLE settings DROP COLUMN allow_planned_time;

-- +goose Down
-- Going back keeps a year ahead allowed; the same day alone isn't, as the
-- old setting can only allow a year.
ALTER TABLE settings ADD COLUMN allow_planned_time boolean NOT NULL DEFAULT false;
UPDATE settings SET allow_planned_time = planned_time = 'year';
ALTER TABLE settings DROP COLUMN planned_time;
