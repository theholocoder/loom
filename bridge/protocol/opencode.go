package protocol

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/proc"
	"github.com/theholocoder/loom/bridge/report"
	"github.com/theholocoder/loom/bridge/shellenv"
)

// probeTimeout bounds the whole OpenCode probe.
const probeTimeout = 15 * time.Second

// probeSettleTimeout bounds how long the probe waits for OpenCode's plugins to
// settle in the location it asks about; it asks anyway after that, within
// probeTimeout. A variable for tests.
var probeSettleTimeout = 10 * time.Second

// probeSettlePoll is how often the probe asks whether they have.
const probeSettlePoll = 100 * time.Millisecond

// probeGrace is how long the probe server gets to exit once its stdin is
// closed before it is killed.
const probeGrace = 5 * time.Second

// maxModelsOutput bounds what `GET /api/model` may answer: about 1 KB a model,
// with room for users of providers listing hundreds. It stays well under
// MaxFrameSize.
const maxModelsOutput = 8 << 20

const maxAgentsOutput = 32 << 20

// maxSkillsOutput bounds what `GET /api/skill` may answer: it carries each
// skill's whole SKILL.md, which the probe leaves out of what it reports.
const maxSkillsOutput = 32 << 20

type probeParams struct {
	Command string `json:"command,omitempty"`
	// Directory, when given, is a checkout to list the models of.
	Directory string `json:"directory,omitempty"`
}

type probeResult struct {
	// Integrations is OpenCode's `GET /api/integration` list, as it reported it.
	Integrations json.RawMessage `json:"integrations"`
	// Models is OpenCode's `GET /api/model` list for the checkout params.Directory,
	// as it reported it; absent without a directory.
	Models json.RawMessage `json:"models,omitempty"`
	// DefaultModel is which model OpenCode's `GET /api/model/default` says a
	// session runs without one picked, for params.Directory; absent without a
	// directory, or when OpenCode doesn't say.
	DefaultModel *modelRef `json:"defaultModel,omitempty"`
	// Commands is OpenCode's `GET /api/command` list for params.Directory, as
	// it reported it; absent without a directory, or when OpenCode can't list
	// them.
	Commands json.RawMessage `json:"commands,omitempty"`
	// Skills is OpenCode's `GET /api/skill` list for params.Directory, each
	// with only its id, name, description and where it comes from; absent when there are none, or as
	// Commands is.
	Skills        []probeSkill        `json:"skills,omitempty"`
	PrimaryAgents []probePrimaryAgent `json:"primaryAgents,omitempty"`
}

type subagentsParams struct {
	Command   string `json:"command,omitempty"`
	Directory string `json:"directory"`
}

type subagentsResult struct {
	Subagents []probeSubagent `json:"subagents"`
}

type probeSubagent struct {
	ID          string `json:"id"`
	Description string `json:"description,omitempty"`
}

type probePrimaryAgent struct {
	probeSubagent
	Name string `json:"name,omitempty"`
}

type apiAgent struct {
	probePrimaryAgent
	Mode   string `json:"mode"`
	Hidden bool   `json:"hidden"`
}

func (a apiAgent) mentionable() bool {
	return a.ID != "" && !a.Hidden && (a.Mode == "subagent" || a.Mode == "all")
}

func (a apiAgent) primary() bool {
	return a.ID != "" && !a.Hidden && (a.Mode == "primary" || a.Mode == "all")
}

// modelRef is which model a model is: not its settings, which may hold a key.
type modelRef struct {
	ID         string `json:"id"`
	ProviderID string `json:"providerID"`
}

// probeSkill is what the probe reports of a skill: not its path or content.
type probeSkill struct {
	// ID is OpenCode's id for it.
	ID string `json:"id"`
	// Name is what the user types after `/`.
	Name string `json:"name"`
	// Description says what it does, as its SKILL.md does.
	Description string `json:"description,omitempty"`
	// Source is where it comes from (see skillSource); absent when unknown.
	Source string `json:"source,omitempty"`
}

// apiSkill is a skill as OpenCode's `GET /api/skill` lists it: only what the
// probe reads.
type apiSkill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// Path is its SKILL.md, absolute, or `skill://…` for OpenCode's own.
	Path string `json:"path"`
}

// skillSource says where the skill at path comes from: "project" when it is
// in the checkout directory, "built-in" for OpenCode's own (`skill://…`), and
// "personal" when it is elsewhere on the machine; "" without a path. Symlinks
// are resolved on both sides, and case is ignored where the OS does.
func skillSource(path, directory string) string {
	switch {
	case path == "":
		return ""
	case strings.HasPrefix(path, "skill://"):
		return "built-in"
	}
	rel, err := filepath.Rel(resolved(directory), resolved(path))
	if err != nil || filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "personal"
	}
	return "project"
}

// resolved is path with its symlinks resolved, as far as it exists: what
// doesn't exist (any more) is kept as written.
func resolved(path string) string {
	path = filepath.Clean(path)
	rest := ""
	for {
		if real, err := filepath.EvalSymlinks(path); err == nil {
			return filepath.Join(real, rest)
		}
		parent := filepath.Dir(path)
		if parent == path {
			return filepath.Join(path, rest)
		}
		rest = filepath.Join(filepath.Base(path), rest)
		path = parent
	}
}

// probeOpencode starts a short-lived, private `opencode serve --stdio` and
// asks it for its integrations, which is how main tells whether OpenCode is
// signed in, and, given a directory, the models, commands and skills it
// offers there. It asks all of them in that directory (or, without one, in
// the server's own), once OpenCode's plugins have settled there: until then
// OpenCode answers with what it has loaded so far, often nothing. It never
// runs `opencode auth list` or `opencode models`, which start the user's
// shared background service.
//
// The server prints {"url": ...} on stdout, guards its API with HTTP Basic
// auth using OPENCODE_SERVER_PASSWORD, and exits when its stdin closes.
func probeOpencode(ctx context.Context, env shellenv.Env, params probeParams) (*probeResult, *Error) {
	result := &probeResult{}
	failure := withOpencode(ctx, env, params.Command, params.Directory, func(get opencodeGet) *Error {
		integrations, failure := get("/api/integration", maxOutput)
		if failure != nil {
			return failure
		}
		result.Integrations = integrations
		if params.Directory != "" {
			models, failure := get("/api/model", maxModelsOutput)
			if failure != nil {
				return failure
			}
			result.Models = models
			// Without a default the models are still worth having.
			if model, failure := get("/api/model/default", maxOutput); failure == nil {
				var ref modelRef
				if json.Unmarshal(model, &ref) == nil && ref.ID != "" && ref.ProviderID != "" {
					result.DefaultModel = &ref
				}
			}
			// Without commands and skills the models are still worth having.
			if commands, failure := get("/api/command", maxOutput); failure == nil {
				result.Commands = commands
			}
			if skills, failure := get("/api/skill", maxSkillsOutput); failure == nil {
				var listed []apiSkill
				if json.Unmarshal(skills, &listed) == nil {
					for _, skill := range listed {
						result.Skills = append(result.Skills, probeSkill{ID: skill.ID, Name: skill.Name, Description: skill.Description, Source: skillSource(skill.Path, params.Directory)})
					}
				}
			}
			if agents, failure := get("/api/agent", maxAgentsOutput); failure == nil {
				var listed []apiAgent
				if json.Unmarshal(agents, &listed) == nil {
					for _, agent := range listed {
						if agent.primary() {
							result.PrimaryAgents = append(result.PrimaryAgents, agent.probePrimaryAgent)
						}
					}
				}
			}
		}
		return nil
	})
	if failure != nil {
		return nil, failure
	}
	return result, nil
}

func opencodeSubagents(ctx context.Context, env shellenv.Env, params subagentsParams) (*subagentsResult, *Error) {
	if params.Directory == "" {
		return nil, &Error{Code: "bad_params", Message: "opencode.subagents needs a directory"}
	}
	result := &subagentsResult{Subagents: []probeSubagent{}}
	failure := withOpencode(ctx, env, params.Command, params.Directory, func(get opencodeGet) *Error {
		agents, failure := get("/api/agent", maxAgentsOutput)
		if failure != nil {
			return failure
		}
		var listed []apiAgent
		if err := json.Unmarshal(agents, &listed); err != nil {
			return probeFailed(fmt.Errorf("GET /api/agent answered something other than a list of agents: %w", err))
		}
		for _, agent := range listed {
			if agent.mentionable() {
				result.Subagents = append(result.Subagents, agent.probeSubagent)
			}
		}
		return nil
	})
	if failure != nil {
		return nil, failure
	}
	return result, nil
}

type opencodeGet func(path string, limit int64) (json.RawMessage, *Error)

func withOpencode(ctx context.Context, env shellenv.Env, command, directory string, ask func(get opencodeGet) *Error) *Error {
	failure := askOpencode(ctx, env, command, directory, ask)
	if failure != nil && ctx.Err() != nil {
		return &Error{Code: "cancelled", Message: "the bridge is shutting down"}
	}
	return failure
}

func askOpencode(ctx context.Context, env shellenv.Env, command, directory string, ask func(get opencodeGet) *Error) *Error {
	if command == "" {
		command = "opencode"
	}
	path, err := env.LookPath(command)
	if err != nil {
		return &Error{Code: "not_found", Message: fmt.Sprintf("%s is not on the PATH", command)}
	}
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return probeFailed(err)
	}
	password := hex.EncodeToString(secret)

	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0")
	cmd.Env = append(env.ForTools(), "OPENCODE_SERVER_PASSWORD="+password)
	proc.Isolate(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return probeFailed(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return probeFailed(err)
	}
	stderr := &cappedBuffer{limit: maxOutput}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return probeFailed(err)
	}
	exited := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(exited)
	}()
	defer func() {
		stdin.Close()
		select {
		case <-exited:
		case <-time.After(probeGrace):
			_ = proc.Kill(cmd)
			<-exited
		}
	}()

	urls := make(chan string, 1)
	go func() {
		defer report.Recover()
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			var line struct {
				URL string `json:"url"`
			}
			if json.Unmarshal(scanner.Bytes(), &line) == nil && line.URL != "" {
				urls <- line.URL
				break
			}
		}
		close(urls)
		// Keep reading so the server never blocks writing to a full pipe.
		_, _ = io.Copy(io.Discard, stdout)
	}()
	var url string
	select {
	case url = <-urls:
	case <-ctx.Done():
	}
	if url == "" {
		select {
		case <-exited:
		case <-ctx.Done():
		}
		if strings.Contains(stderr.String(), "SQLiteError: locking protocol") {
			return &Error{Code: "database_unlockable", Message: "OpenCode can't lock its SQLite database on this filesystem"}
		}
		return probeFailed(errors.New("opencode serve did not report its URL" + stderrSuffix(stderr)))
	}

	base := strings.TrimRight(url, "/")
	awaitSettled(ctx, base, password, directory)
	return ask(func(path string, limit int64) (json.RawMessage, *Error) {
		return probeGet(ctx, base, password, path, directory, limit)
	})
}

// awaitSettled waits, within probeSettleTimeout, until OpenCode's plugins have
// settled in directory ("" for the server's own): until then `GET /api/plugin`
// lists none (OpenCode has built-in ones), and its other lists are only what
// it has loaded so far. It doesn't wait for an OpenCode that can't list its
// plugins: one answering an error, or something other than a list.
func awaitSettled(ctx context.Context, base, password, directory string) {
	ctx, cancel := context.WithTimeout(ctx, probeSettleTimeout)
	defer cancel()
	for {
		plugins, failure := probeGet(ctx, base, password, "/api/plugin", directory, maxOutput)
		if failure != nil {
			return
		}
		var listed []json.RawMessage
		if json.Unmarshal(plugins, &listed) != nil || len(listed) > 0 {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(probeSettlePoll):
		}
	}
}

// probeGet asks the probe server for `path` and returns its data. A directory
// scopes the request to that checkout, as OpenCode reads it from the
// x-opencode-directory header (it ignores a `directory` query parameter).
func probeGet(ctx context.Context, base, password, path, directory string, limit int64) (json.RawMessage, *Error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, probeFailed(err)
	}
	req.SetBasicAuth("opencode", password)
	req.Header.Set("Accept", "application/json")
	if directory != "" {
		req.Header.Set("x-opencode-directory", directory)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, probeFailed(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil {
		return nil, probeFailed(err)
	}
	if res.StatusCode != http.StatusOK {
		return nil, probeFailed(fmt.Errorf("GET %s answered %s", path, res.Status))
	}
	// OpenCode wraps most results as {"data": ...}.
	var wrapped struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &wrapped); err != nil {
		return nil, probeFailed(fmt.Errorf("GET %s answered something other than JSON", path))
	}
	if len(wrapped.Data) == 0 {
		return nil, probeFailed(fmt.Errorf("GET %s answered no data", path))
	}
	return wrapped.Data, nil
}

func probeFailed(err error) *Error {
	return &Error{Code: "probe_failed", Message: err.Error()}
}

func stderrSuffix(stderr *cappedBuffer) string {
	text := strings.TrimSpace(stderr.String())
	if text == "" {
		return ""
	}
	if len(text) > 500 {
		text = text[len(text)-500:]
	}
	return ": " + text
}
