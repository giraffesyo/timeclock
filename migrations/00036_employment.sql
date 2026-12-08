-- +goose Up
-- When each person worked here: one row a stint, so someone who leaves and
-- comes back has two. Company holidays pay them inside a stint, and expected
-- hours and timesheets apply in one. A stint without a last day is still going.
-- Someone with no stints is treated as always employed while active.
CREATE TABLE employment (
    workspace_id uuid NOT NULL,
    person_id    text NOT NULL,
    started      date NOT NULL,
    last_day     date CHECK (last_day >= started),
    PRIMARY KEY (workspace_id, person_id, started),
    FOREIGN KEY (workspace_id, person_id) REFERENCES people (workspace_id, id) ON DELETE CASCADE
);

-- Each start date becomes a stint that's still going.
INSERT INTO employment (workspace_id, person_id, started)
SELECT workspace_id, id, start_date FROM people WHERE start_date IS NOT NULL;
ALTER TABLE people DROP COLUMN start_date;

-- +goose Down
-- Going back keeps the start of each person's latest stint.
ALTER TABLE people ADD COLUMN start_date date;
UPDATE people p SET start_date = (SELECT max(e.started) FROM employment e WHERE e.workspace_id = p.workspace_id AND e.person_id = p.id);
DROP TABLE employment;
