-- +goose Up
-- When on its day time off is taken, as wall-clock times in the person's time
-- zone, for a calendar to show it then. Both or neither: time off without
-- them is the whole day, or hours given without a time.
ALTER TABLE time_off ADD COLUMN start_time time, ADD COLUMN end_time time;
ALTER TABLE time_off ADD CONSTRAINT time_off_times_check
    CHECK ((start_time IS NULL) = (end_time IS NULL) AND (start_time IS NULL OR end_time > start_time));

-- +goose Down
ALTER TABLE time_off DROP CONSTRAINT time_off_times_check;
ALTER TABLE time_off DROP COLUMN end_time, DROP COLUMN start_time;
