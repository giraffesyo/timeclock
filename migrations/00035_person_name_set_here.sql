-- +goose Up
-- A name an admin set in Timeclock, such as a former employee's full name:
-- the host's directory no longer replaces it, until an admin clears it.
ALTER TABLE people ADD COLUMN name_set_here boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE people DROP COLUMN name_set_here;
