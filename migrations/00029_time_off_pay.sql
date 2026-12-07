-- +goose Up
-- Time off pay: whether the time off someone records is paid, as vacation
-- (PTO) or sick time. Someone without it still records time off, which is
-- tracked but left out of their paid hours. The workspace's default and each
-- person's own choice (null follows the workspace), like holiday pay.
ALTER TABLE settings ADD COLUMN time_off_pay boolean NOT NULL DEFAULT true;
ALTER TABLE people ADD COLUMN time_off_pay boolean;

-- +goose Down
ALTER TABLE people DROP COLUMN time_off_pay;
ALTER TABLE settings DROP COLUMN time_off_pay;
