package protocol_test

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"
	"time"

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
		"five_hour": {"utilization": 28.0, "utilization_precise": 27.3, "resets_at": "2026-12-15T12:00:00.283175+00:00"},
		"seven_day": {"utilization": 40, "resets_at": "2026-12-15T23:00:00.283195+00:00"},
		"seven_day_opus": null,
		"seven_day_sonnet": null,
		"extra_usage": {"is_enabled": false},
		"limits": [
			{"kind": "session", "group": "session", "percent": 28, "percent_precise": 27.3, "resets_at": "2026-12-15T12:00:00.283175+00:00", "scope": null, "severity": "normal", "is_active": false},
			{"kind": "weekly_all", "group": "weekly", "percent": 40, "percent_precise": 39.7, "resets_at": "2026-12-15T23:00:00.283195+00:00", "scope": null, "severity": "normal", "is_active": true},
			{"kind": "weekly_scoped", "group": "weekly", "percent": 4, "percent_precise": 3.5, "resets_at": "2026-12-15T23:00:00.283365+00:00",
				"scope": {"model": {"id": null, "display_name": "Fable"}, "surface": null}, "severity": "normal", "is_active": false}
		]
	}`)
	p := startBridgeOn(t, protocol.Machine{Home: home, ClaudeUsageURL: url})

	got := p.call(1, "claude.limits", nil)

	want := map[string]any{"windows": map[string]any{
		"five_hour":       map[string]any{"utilization": 0.273, "resetsAt": float64(1797336000)},
		"seven_day":       map[string]any{"utilization": 0.4, "resetsAt": float64(1797375600)},
		"seven_day_fable": map[string]any{"utilization": 0.035, "resetsAt": float64(1797375600)},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("claude.limits = %v, want %v", got, want)
	}
}

func TestClaudeLimitsKeyEachScopedLimitByItsModelAndSkipWhatTheyCannotRead(t *testing.T) {
	home := t.TempDir()
	write(t, filepath.Join(home, ".claude", ".credentials.json"), `{"claudeAiOauth":{"accessToken":"sk-ant-oat-1"}}`, 0o600)
	url := usageEndpoint(t, "sk-ant-oat-1", `{
		"five_hour": {"utilization": 26.0, "utilization_precise": 25.5, "resets_at": "2026-12-04T13:20:00.371434+00:00"},
		"seven_day": {"utilization": 40, "resets_at": "not a time"},
		"limits": [
			{"kind": "weekly_scoped", "percent": 4, "resets_at": "2026-12-09T11:00:00+00:00", "scope": {"model": {"id": null, "display_name": "Big Model 2"}}},
			{"kind": "weekly_scoped", "percent": 9, "resets_at": "2026-12-09T11:00:00+00:00", "scope": {"model": null, "surface": "web"}},
			{"kind": "weekly_scoped", "percent": -1, "resets_at": "2026-12-09T11:00:00+00:00", "scope": {"model": {"display_name": "Opus"}}},
			{"kind": "weekly_scoped", "percent": 3, "resets_at": "soon", "scope": {"model": {"display_name": "Sonnet"}}},
			{"kind": "session"}
		]
	}`)
	p := startBridgeOn(t, protocol.Machine{Home: home, ClaudeUsageURL: url})

	got := p.call(1, "claude.limits", nil)

	want := map[string]any{"windows": map[string]any{
		"five_hour":             map[string]any{"utilization": 0.255, "resetsAt": float64(1796390400)},
		"seven_day_big_model_2": map[string]any{"utilization": 0.04, "resetsAt": float64(1796814000)},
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

func TestClaudeLimitsSayHowLongARateLimitedLoginShouldWait(t *testing.T) {
	for _, test := range []struct {
		name, retryAfter string
		min, max         float64
	}{
		{"seconds", "90", 90_000, 90_000},
		{"date", time.Now().Add(time.Hour).UTC().Format(http.TimeFormat), 3_500_000, 3_600_000},
		{"past date", "Fri, 04 Dec 2020 13:20:00 GMT", 0, 0},
		{"zero", "0", 0, 0},
		{"negative", "-5", 0, 0},
		{"unreadable", "soon", 0, 0},
		{"absent", "", 0, 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			home := t.TempDir()
			write(t, filepath.Join(home, ".claude", ".credentials.json"), `{"claudeAiOauth":{"accessToken":"sk-ant-oat-1"}}`, 0o600)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if test.retryAfter != "" {
					w.Header().Set("Retry-After", test.retryAfter)
				}
				w.WriteHeader(http.StatusTooManyRequests)
			}))
			t.Cleanup(server.Close)
			p := startBridgeOn(t, protocol.Machine{Home: home, ClaudeUsageURL: server.URL})

			p.send(map[string]any{"id": 1, "method": "claude.limits"})
			failure, _ := p.response(1)["error"].(map[string]any)

			if failure["code"] != "rate_limited" {
				t.Fatalf("claude.limits failed with %v, want rate_limited", failure)
			}
			wait, sent := failure["retryAfterMs"].(float64)
			if sent != (test.max > 0) || wait < test.min || wait > test.max {
				t.Fatalf("claude.limits said to wait %v ms, want %v to %v", failure["retryAfterMs"], test.min, test.max)
			}
		})
	}
}

func limitsError(t *testing.T, p *peer, id int) string {
	t.Helper()
	p.send(map[string]any{"id": id, "method": "claude.limits"})
	failure, _ := p.response(float64(id))["error"].(map[string]any)
	code, _ := failure["code"].(string)
	return code
}
