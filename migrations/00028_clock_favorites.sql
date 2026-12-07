-- +goose Up
CREATE UNIQUE INDEX projects_workspace_id_key ON projects (workspace_id, id);
CREATE TABLE clock_favorites (
    workspace_id uuid NOT NULL,
    person_id    text NOT NULL,
    id           uuid NOT NULL,
    note         text NOT NULL CHECK (char_length(note) <= 2000),
    project_id   uuid,
    pin_order    bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (workspace_id, person_id, id),
    FOREIGN KEY (workspace_id, person_id) REFERENCES people (workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
    CHECK (note <> '' OR project_id IS NOT NULL)
);
CREATE INDEX clock_favorites_project ON clock_favorites (workspace_id, project_id) WHERE project_id IS NOT NULL;

-- +goose Down
DROP TABLE clock_favorites;
DROP INDEX projects_workspace_id_key;
