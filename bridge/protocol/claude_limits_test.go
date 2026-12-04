package protocol_test

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/theholocoder/loom/bridge/protocol"
)

func usageEndpoint(t *testing.T, token, body string) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("anthropic-beta") != "oauth-2025-04-20" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func TestClaudeLimitsAreTheWindowsTheUsageEndpointReportsForTheLogin(t *testing.T) {
	home := t.TempDir()
	write(t, filepath.Join(home, ".claude", ".credentials.json"), `{"claudeAiOauth":{"accessToken":"sk-ant-oat-1","subscriptionType":"team"}}`, 0o600)
	url := usageEndpoint(t, "sk-ant-oat-1", `{
		"five_hour": {"utilization": 26.0, "utilization_precise": 25.5, "resets_at": "2026-12-04T13:20:00.371434+00:00"},
		"seven_day": {"utilization": 50, "resets_at": "2026-12-09T11:00:00+00:00"},
		"seven_day_opus": null,
		"seven_day_overage_included": {"utilization": 40, "resets_at": "not a time"},
		"extra_usage": {"is_enabled": false},
		"limits": [{"kind": "session"}]
	}`)
	p := startBridgeOn(t, protocol.Machine{Home: home, ClaudeUsageURL: url})

	got := p.call(1, "claude.limits", nil)

	want := map[string]any{"windows": map[string]any{
		"five_hour": map[string]any{"utilization": 0.255, "resetsAt": float64(1796390400)},
		"seven_day": map[string]any{"utilization": 0.5, "resetsAt": float64(1796814000)},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("claude.limits = %v, want %v", got, want)
	}
}

func TestClaudeLimitsAreRefusedWithoutAClaudeAiLogin(t *testing.T) {
	home := t.TempDir()
	url := usageEndpoint(t, "sk-ant-oat-1", `{}`)
	p := startBridgeOn(t, protocol.Machine{Home: home, ClaudeUsageURL: url})
	if code := limitsError(t, p, 1); code != "not_signed_in" {
		t.Fatalf("claude.limits without a login failed with %q, want not_signed_in", code)
	}

	write(t, filepath.Join(home, ".claude", ".credentials.json"), `{"claudeAiOauth":{"accessToken":"sk-ant-oat-expired"}}`, 0o600)
	if code := limitsError(t, p, 2); code != "not_signed_in" {
		t.Fatalf("claude.limits with a refused token failed with %q, want not_signed_in", code)
	}
}

func limitsError(t *testing.T, p *peer, id int) string {
	t.Helper()
	p.send(map[string]any{"id": id, "method": "claude.limits"})
	failure, _ := p.response(float64(id))["error"].(map[string]any)
	code, _ := failure["code"].(string)
	return code
}
