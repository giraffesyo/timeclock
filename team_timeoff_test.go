package timeclock_test

import (
	"maps"
	"net/http"
	"testing"
)

func TestTeamTimeOffAPI(t *testing.T) {
	h := mounted(t)
	const api = "/timeclock/api/v1"
	const base = api + "/team/time-off?"
	const day = base + "from=2026-07-01&to=2026-07-01"
	if rec, _ := call(t, h, "", http.MethodGet, day, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", rec.Code)
	}
	for _, query := range []string{
		"from=2026-07-01", "to=2026-07-01", "from=bad&to=2026-07-01",
		"from=2026-07-02&to=2026-07-01", "from=2026-07-01&to=2026-09-01",
	} {
		if rec, _ := call(t, h, "ada", http.MethodGet, base+query, ""); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: %d %s", query, rec.Code, rec.Body)
		}
	}
	rec, body := call(t, h, "ada", http.MethodGet, base+"from=2026-07-01&to=2026-08-31", "")
	if rows, ok := body["timeOff"].([]any); rec.Code != http.StatusOK || !ok || len(rows) != 0 {
		t.Fatalf("empty 62-day calendar: %d %s", rec.Code, rec.Body)
	}

	// Even with a request and a decision note, Ada sees only that Pat is out.
	rec, body = call(t, h, "pat", http.MethodPost, api+"/time-off", `{"from":"2026-07-01","to":"2026-07-01","kind":"sick","hours":4.5,"note":"private"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("request: %d %s", rec.Code, rec.Body)
	}
	id := body["timeOff"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := call(t, h, "pat", http.MethodPost, api+"/time-off/"+id+"/decision", `{"approve":true,"note":"private"}`); rec.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", rec.Code, rec.Body)
	}
	rec, body = call(t, h, "ada", http.MethodGet, day, "")
	rows, ok := body["timeOff"].([]any)
	if rec.Code != http.StatusOK || !ok || len(rows) != 1 {
		t.Fatalf("single day: %d %s", rec.Code, rec.Body)
	}
	row := rows[0].(map[string]any)
	key, _ := row["personId"].(string)
	if key == "" || key == "pat" || key == id || !maps.Equal(row, map[string]any{
		"personId": key, "personName": "Pat Admin", "day": "2026-07-01", "hours": 4.5, "status": "approved",
	}) {
		t.Fatalf("Ada sees %v", row)
	}
}
