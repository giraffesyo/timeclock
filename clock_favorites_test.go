package timeclock_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestClockFavoritesAPI(t *testing.T) {
	h := mounted(t)
	const base = "/timeclock/api/v1/clock/favorites"
	request := func(user, method, path, body string, want int) (*httptest.ResponseRecorder, map[string]any) {
		t.Helper()
		rec, data := call(t, h, user, method, path, body)
		if rec.Code != want {
			t.Fatalf("%s %s as %q: %d %s, want %d", method, path, user, rec.Code, rec.Body, want)
		}
		return rec, data
	}
	request("", http.MethodGet, base, "", http.StatusUnauthorized)
	unseen, empty := request("ada", http.MethodGet, base, "", http.StatusOK)
	if items, ok := empty["favorites"].([]any); !ok || len(items) != 0 || unseen.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("empty favorites response: %s, %v", unseen.Body, unseen.Header())
	}
	request("ada", http.MethodPost, base, `{"note":"  "}`, http.StatusUnprocessableEntity)
	_, project := request("pat", http.MethodPost, "/timeclock/api/v1/projects", `{"name":"Build","billable":false}`, http.StatusOK)
	projectID, ok := project["id"].(string)
	if !ok || projectID == "" {
		t.Fatalf("missing project id: %v", project)
	}
	_, favorite := request("ada", http.MethodPost, base, `{"note":"  Review  ","projectId":"`+projectID+`"}`, http.StatusOK)
	id, ok := favorite["id"].(string)
	if !ok || id == "" || favorite["note"] != "Review" || favorite["projectId"] != projectID {
		t.Fatalf("pinned favorite: %v", favorite)
	}
	_, repeat := request("ada", http.MethodPost, base, `{"note":"Review","projectId":"`+projectID+`"}`, http.StatusOK)
	if repeat["id"] != id {
		t.Fatalf("favorite id changed: %v", repeat)
	}

	path := base + "/" + id
	_, other := request("pat", http.MethodGet, base, "", http.StatusOK)
	if items, ok := other["favorites"].([]any); !ok || len(items) != 0 {
		t.Fatalf("admin sees another person's favorites: %v", other)
	}
	request("pat", http.MethodPost, path+"/activate", "", http.StatusNotFound)
	request("pat", http.MethodDelete, path, "", http.StatusNotFound)
	for _, methodPath := range [][2]string{{http.MethodGet, base}, {http.MethodPost, path + "/activate"}, {http.MethodDelete, path}} {
		req := httptest.NewRequestWithContext(t.Context(), methodPath[0], methodPath[1], nil)
		req.Header.Set("X-Test-User", "ada")
		req.Header.Set("X-Test-Workspace", "elsewhere")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if methodPath[0] == http.MethodGet {
			if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"favorites":[]`) {
				t.Fatalf("other workspace sees favorites: %d %s", rec.Code, rec.Body)
			}
		} else if rec.Code != http.StatusNotFound {
			t.Fatalf("other workspace can %s: %d %s", methodPath[1], rec.Code, rec.Body)
		}
	}

	_, entry := request("ada", http.MethodPost, path+"/activate", "", http.StatusOK)
	if entry["id"] == nil || entry["personId"] != "ada" || entry["projectId"] != projectID || entry["note"] != "Review" || entry["endedAt"] != nil {
		t.Fatalf("activated favorite: %v", entry)
	}
	request("ada", http.MethodDelete, path, "", http.StatusNoContent)
	request("ada", http.MethodPost, path+"/activate", "", http.StatusNotFound)
	_, me := request("ada", http.MethodGet, "/timeclock/api/v1/me", "", http.StatusOK)
	if running, ok := me["running"].(map[string]any); !ok || running["id"] != entry["id"] {
		t.Fatalf("unpin changed the clock: %v", me["running"])
	}
}
