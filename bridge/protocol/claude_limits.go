package protocol

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

const claudeUsageURL = "https://api.anthropic.com/api/oauth/usage"

const claudeLimitsTimeout = 15 * time.Second

const claudeKeychainService = "Claude Code-credentials"

type claudeLimitWindow struct {
	Utilization float64 `json:"utilization"`
	ResetsAt    int64   `json:"resetsAt"`
}

type claudeLimitsResult struct {
	Windows map[string]claudeLimitWindow `json:"windows"`
}

type claudeUsageWindow struct {
	Utilization        *float64 `json:"utilization"`
	UtilizationPrecise *float64 `json:"utilization_precise"`
	ResetsAt           *string  `json:"resets_at"`
}

func claudeLimits(ctx context.Context, env shellenv.Env, home, url string) (*claudeLimitsResult, *Error) {
	token, err := claudeAccessToken(ctx, env, home)
	if err != nil {
		return nil, &Error{Code: "not_signed_in", Message: err.Error()}
	}
	ctx, cancel := context.WithTimeout(ctx, claudeLimitsTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("anthropic-beta", "oauth-2025-04-20")
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, &Error{Code: "unreachable", Message: err.Error()}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, &Error{Code: "not_signed_in", Message: fmt.Sprintf("the usage endpoint answered %d", resp.StatusCode)}
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, &Error{Code: "rate_limited", Message: fmt.Sprintf("the usage endpoint answered %d", resp.StatusCode), RetryAfterMs: retryAfter(resp.Header.Get("Retry-After")).Milliseconds()}
	}
	if resp.StatusCode != http.StatusOK {
		return nil, &Error{Code: "read_failed", Message: fmt.Sprintf("the usage endpoint answered %d", resp.StatusCode)}
	}
	var windows map[string]json.RawMessage
	if err := json.Unmarshal(body, &windows); err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	result := &claudeLimitsResult{Windows: map[string]claudeLimitWindow{}}
	for name, raw := range windows {
		var window claudeUsageWindow
		if json.Unmarshal(raw, &window) != nil || window.ResetsAt == nil {
			continue
		}
		percent := window.UtilizationPrecise
		if percent == nil {
			percent = window.Utilization
		}
		resetsAt, err := time.Parse(time.RFC3339Nano, *window.ResetsAt)
		if percent == nil || *percent < 0 || err != nil {
			continue
		}
		result.Windows[name] = claudeLimitWindow{Utilization: *percent / 100, ResetsAt: resetsAt.Unix()}
	}
	return result, nil
}

func retryAfter(header string) time.Duration {
	if seconds, err := strconv.ParseUint(header, 10, 32); err == nil {
		return time.Duration(seconds) * time.Second
	}
	if at, err := http.ParseTime(header); err == nil {
		return max(0, time.Until(at))
	}
	return 0
}

func claudeAccessToken(ctx context.Context, env shellenv.Env, home string) (string, error) {
	configDir := env.Get("CLAUDE_CONFIG_DIR")
	if configDir == "" {
		configDir = filepath.Join(home, ".claude")
	}
	stored, err := os.ReadFile(filepath.Join(configDir, ".credentials.json"))
	if errors.Is(err, fs.ErrNotExist) && runtime.GOOS == "darwin" && env.Get("CLAUDE_CONFIG_DIR") == "" {
		stored, err = keychainCredentials(ctx, env)
	}
	if err != nil {
		return "", fmt.Errorf("no Claude Code login: %w", err)
	}
	var credentials struct {
		ClaudeAiOauth struct {
			AccessToken string `json:"accessToken"`
		} `json:"claudeAiOauth"`
	}
	if err := json.Unmarshal(stored, &credentials); err != nil {
		return "", fmt.Errorf("unreadable Claude Code login: %w", err)
	}
	if credentials.ClaudeAiOauth.AccessToken == "" {
		return "", errors.New("Claude Code is not logged in with claude.ai")
	}
	return credentials.ClaudeAiOauth.AccessToken, nil
}

func keychainCredentials(ctx context.Context, env shellenv.Env) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, claudeLimitsTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "security", "find-generic-password", "-a", env.Get("USER"), "-w", "-s", claudeKeychainService).Output()
	if err != nil {
		return nil, fmt.Errorf("not in the keychain: %w", err)
	}
	return []byte(strings.TrimSpace(string(out))), nil
}
