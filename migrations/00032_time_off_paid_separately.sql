-- +goose Up
-- A third way to pay time off: outside the payroll export, such as leave paid
-- under a payroll policy of its own. It's tracked, and in neither PTO nor sick.
ALTER TABLE time_off_types DROP CONSTRAINT time_off_types_pays_as_check;
ALTER TABLE time_off_types ADD CONSTRAINT time_off_types_pays_as_check CHECK (pays_as IN ('vacation', 'sick', 'separate'));
ALTER TABLE time_off DROP CONSTRAINT time_off_kind_check;
ALTER TABLE time_off ADD CONSTRAINT time_off_kind_check CHECK (kind IN ('vacation', 'sick', 'separate'));

-- +goose Down
DELETE FROM time_off WHERE kind = 'separate';
DELETE FROM time_off_types WHERE pays_as = 'separate';
ALTER TABLE time_off DROP CONSTRAINT time_off_kind_check;
ALTER TABLE time_off ADD CONSTRAINT time_off_kind_check CHECK (kind IN ('vacation', 'sick'));
ALTER TABLE time_off_types DROP CONSTRAINT time_off_types_pays_as_check;
ALTER TABLE time_off_types ADD CONSTRAINT time_off_types_pays_as_check CHECK (pays_as IN ('vacation', 'sick'));
