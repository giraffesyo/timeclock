-- +goose Up
-- Each person's first day, when known. Company holidays pay them from then,
-- and pay periods that end before it don't expect a timesheet from them.
ALTER TABLE people ADD COLUMN start_date date;

-- +goose Down
ALTER TABLE people DROP COLUMN start_date;
