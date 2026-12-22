package protocol_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/protocol"
)

// transcriptLine is one line of a Claude Code transcript, as claude 2.1.332
// writes it: only what the bridge reads, and some it doesn't.
type transcriptLine map[string]any

func userLine(session, cwd string, at time.Time) transcriptLine {
	return transcriptLine{"type": "user", "sessionId": session, "cwd": cwd, "timestamp": at.UTC().Format(time.RFC3339Nano), "message": map[string]any{"role": "user", "content": "Fix the login bug"}}
}

func assistantLines(session, cwd, id, model, stop string, at time.Time, usage map[string]any, blocks ...string) []transcriptLine {
	var lines []transcriptLine
	for i, block := range blocks {
		lines = append(lines, transcriptLine{
			"type":      "assistant",
			"sessionId": session,
			"cwd":       cwd,
			"timestamp": at.Add(time.Duration(i) * time.Millisecond).UTC().Format(time.RFC3339Nano),
			"message":   map[string]any{"id": id, "model": model, "role": "assistant", "stop_reason": stop, "usage": usage, "content": []any{map[string]any{"type": block}}},
		})
	}
	return lines
}

func usageOf(input, output, thinking, cacheRead, cacheWrite int) map[string]any {
	return map[string]any{"input_tokens": input, "output_tokens": output, "cache_read_input_tokens": cacheRead, "cache_creation_input_tokens": cacheWrite, "output_tokens_details": map[string]any{"thinking_tokens": thinking}}
}

func writeTranscript(t *testing.T, path string, changed time.Time, lines ...[]transcriptLine) {
	t.Helper()
	var text strings.Builder
	for _, group := range lines {
		for _, line := range group {
			if verbatim, ok := line["\x00raw"].(string); ok {
				text.WriteString(verbatim + "\n")
				continue
			}
			encoded, err := json.Marshal(line)
			if err != nil {
				t.Fatal(err)
			}
			text.Write(encoded)
			text.WriteString("\n")
		}
	}
	write(t, path, text.String(), 0o644)
	if err := os.Chtimes(path, changed, changed); err != nil {
		t.Fatal(err)
	}
}

func one(line transcriptLine) []transcriptLine { return []transcriptLine{line} }

func raw(text string) []transcriptLine { return []transcriptLine{{"\x00raw": text}} }

func claudeBridge(t *testing.T) (*peer, string) {
	t.Helper()
	home := t.TempDir()
	return startBridgeOn(t, protocol.Machine{Home: home}), filepath.Join(home, ".claude", "projects")
}

func conversations(t *testing.T, p *peer, id int, params map[string]any) []map[string]any {
	t.Helper()
	var found []map[string]any
	for page := 0; ; page++ {
		result := p.call(id*100+page, "claude.conversations", params)
		for _, c := range result["conversations"].([]any) {
			found = append(found, c.(map[string]any))
		}
		next, ok := result["next"]
		if !ok {
			break
		}
		params = withParam(params, "after", next)
	}
	sort.Slice(found, func(i, j int) bool { return found[i]["id"].(string) < found[j]["id"].(string) })
	return found
}

func steps(t *testing.T, p *peer, id int, params map[string]any) ([]map[string]any, int) {
	t.Helper()
	var found []map[string]any
	pages := 0
	for {
		result := p.call(id*100+pages, "claude.steps", params)
		pages++
		for _, s := range result["steps"].([]any) {
			found = append(found, s.(map[string]any))
		}
		next, ok := result["next"]
		if !ok {
			return found, pages
		}
		params = withParam(params, "after", next)
	}
}

func withParam(params map[string]any, key string, value any) map[string]any {
	out := map[string]any{key: value}
	for k, v := range params {
		if k != key {
			out[k] = v
		}
	}
	return out
}

func millis(at time.Time) float64 { return float64(at.UnixMilli()) }

func TestClaudeConversationsListsEachTranscriptWithItsFolderTimesAndASubagentsParent(t *testing.T) {
	p, projects := claudeBridge(t)
	started := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	changed := started.Add(time.Hour)
	session := "0b9d6c1e-0000-4000-8000-000000000001"
	folder := filepath.Join(projects, "-home-dev-loom")
	writeTranscript(t, filepath.Join(folder, session+".jsonl"), changed,
		one(transcriptLine{"type": "custom-title", "sessionId": session, "customTitle": "Fix login"}),
		one(userLine(session, "/home/dev/loom", started)),
		assistantLines(session, "/home/dev/loom", "msg_1", "claude-sonnet-5-5", "end_turn", started.Add(time.Second), usageOf(10, 5, 0, 0, 0), "text"),
	)
	writeTranscript(t, filepath.Join(folder, session, "subagents", "agent-a83.jsonl"), changed.Add(-time.Minute),
		one(userLine(session, "/home/dev/loom", started.Add(time.Minute))),
	)
	writeTranscript(t, filepath.Join(folder, "agent-b12.jsonl"), changed.Add(-2*time.Minute),
		one(userLine(session, "/home/dev/loom", started.Add(2*time.Minute))),
	)

	got := conversations(t, p, 1, map[string]any{})

	want := []map[string]any{
		{"id": session, "directory": "/home/dev/loom", "updatedAt": millis(changed), "createdAt": millis(started)},
		{"id": "agent-a83", "parentId": session, "directory": "/home/dev/loom", "updatedAt": millis(changed.Add(-time.Minute)), "createdAt": millis(started.Add(time.Minute))},
		{"id": "agent-b12", "parentId": session, "directory": "/home/dev/loom", "updatedAt": millis(changed.Add(-2 * time.Minute)), "createdAt": millis(started.Add(2 * time.Minute))},
	}
	sort.Slice(want, func(i, j int) bool { return want[i]["id"].(string) < want[j]["id"].(string) })
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("claude.conversations =\n%v\nwant\n%v", got, want)
	}
}

func TestClaudeConversationsLeavesOutThoseUnchangedSinceAndPagesTheRest(t *testing.T) {
	p, projects := claudeBridge(t)
	since := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "old.jsonl"), since.Add(-time.Second), one(userLine("old", "/home/dev/loom", since.Add(-time.Hour))))
	var want []string
	for i := range 2500 {
		id := fmt.Sprintf("s%04d", i)
		writeTranscript(t, filepath.Join(projects, "-home-dev-loom", id+".jsonl"), since.Add(time.Duration(i%7)*time.Second), one(userLine(id, "/home/dev/loom", since)))
		want = append(want, id)
	}

	got := conversations(t, p, 1, map[string]any{"since": millis(since)})

	var ids []string
	for _, c := range got {
		ids = append(ids, c["id"].(string))
	}
	if fmt.Sprint(ids) != fmt.Sprint(want) {
		t.Fatalf("claude.conversations since listed %d conversations, want the %d changed since", len(ids), len(want))
	}
}

func TestClaudeConversationsListsNoneWithoutClaudeCodesFolder(t *testing.T) {
	p, _ := claudeBridge(t)

	if got := conversations(t, p, 1, map[string]any{}); len(got) != 0 {
		t.Fatalf("claude.conversations = %v, want none", got)
	}
}

func TestClaudeConversationsReadsTheConfigFolderClaudeCodeIsGiven(t *testing.T) {
	config := t.TempDir()
	p := startBridgeOn(t, protocol.Machine{Home: t.TempDir(), Environ: []string{"CLAUDE_CONFIG_DIR=" + config}})
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	writeTranscript(t, filepath.Join(config, "projects", "-home-dev-loom", "mine.jsonl"), at, one(userLine("mine", "/home/dev/loom", at)))

	if got := conversations(t, p, 1, map[string]any{}); len(got) != 1 || got[0]["id"] != "mine" {
		t.Fatalf("claude.conversations = %v, want the one in CLAUDE_CONFIG_DIR", got)
	}
}

func TestClaudeStepsLeaveOutThoseAForkCopied(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	forked := at.Add(time.Hour)
	copied := append(one(userLine("fork", "/home/dev/loom", at)), assistantLines("fork", "/home/dev/loom", "msg_copied", "claude-sonnet-5-5", "end_turn", forked, usageOf(10, 5, 0, 900, 0), "text")...)
	for _, line := range copied {
		line["forkedFrom"] = map[string]any{"sessionId": "source", "messageUuid": "u1"}
	}
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "fork.jsonl"), forked,
		copied,
		one(userLine("fork", "/home/dev/loom", forked.Add(time.Second))),
		assistantLines("fork", "/home/dev/loom", "msg_own", "claude-sonnet-5-5", "end_turn", forked.Add(2*time.Second), usageOf(3, 4, 0, 0, 0), "text"),
	)

	got, _ := steps(t, p, 1, map[string]any{"id": "fork"})

	if len(got) != 1 || got[0]["id"] != "msg_own" {
		t.Fatalf("claude.steps = %v, want only msg_own", got)
	}
}

func TestClaudeStepsAreOnePerAPIMessageWithEveryTokenKindAndWhetherItEndsTheRun(t *testing.T) {
	p, projects := claudeBridge(t)
	session := "s1"
	cwd := "/home/dev/loom"
	prompt := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	first := prompt.Add(2 * time.Second)
	result := first.Add(5 * time.Second)
	second := result.Add(3 * time.Second)
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", session+".jsonl"), second,
		one(userLine(session, cwd, prompt)),
		assistantLines(session, cwd, "msg_1", "claude-sonnet-5-5", "tool_use", first, usageOf(2, 276, 123, 43291, 3242), "thinking", "text", "tool_use"),
		one(userLine(session, cwd, result)),
		assistantLines(session, cwd, "msg_2", "claude-sonnet-5-5", "end_turn", second, usageOf(3, 40, 0, 46533, 100), "text"),
		assistantLines(session, cwd, "msg_err", "<synthetic>", "stop_sequence", second.Add(time.Second), usageOf(0, 0, 0, 0, 0), "text"),
	)

	got, _ := steps(t, p, 1, map[string]any{"id": session})

	want := []map[string]any{
		{"id": "msg_1", "at": millis(first), "startedAt": millis(prompt), "endsRun": false, "model": "claude-sonnet-5-5", "tokens": map[string]any{"input": 2.0, "output": 153.0, "reasoning": 123.0, "cacheRead": 43291.0, "cacheWrite": 3242.0}},
		{"id": "msg_2", "at": millis(second), "startedAt": millis(result), "endsRun": true, "model": "claude-sonnet-5-5", "tokens": map[string]any{"input": 3.0, "output": 40.0, "reasoning": 0.0, "cacheRead": 46533.0, "cacheWrite": 100.0}},
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("claude.steps =\n%v\nwant\n%v", got, want)
	}
}

func TestClaudeStepsSkipMalformedAndOversizedLines(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	cwd := "/home/dev/loom"
	huge := assistantLines("s1", cwd, "msg_huge", "claude-sonnet-5-5", "end_turn", at.Add(time.Second), usageOf(1, 1, 0, 0, 0), "text")
	huge[0]["padding"] = strings.Repeat("x", 33<<20)
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at,
		raw(`{"type":"assistant","message":{"id":"msg_cut","model":"claude`),
		raw(`not json at all`),
		huge,
		assistantLines("s1", cwd, "msg_ok", "claude-sonnet-5-5", "end_turn", at.Add(2*time.Second), usageOf(7, 8, 0, 0, 0), "text"),
		raw(`{"type":"assistant","timestamp":"2026-11-03T09:00:03Z","message":{"id":"msg_tail","model":"claude-sonnet-5-5","usage":{"input_tokens":`),
	)

	got, _ := steps(t, p, 1, map[string]any{"id": "s1"})

	if len(got) != 1 || got[0]["id"] != "msg_ok" {
		t.Fatalf("claude.steps = %v, want only msg_ok", got)
	}
}

func TestClaudeStepsHonourSinceAndReadASubagentsTranscript(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	cwd := "/home/dev/loom"
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1", "subagents", "agent-a83.jsonl"), at.Add(time.Hour),
		assistantLines("s1", cwd, "msg_before", "claude-haiku-5-5", "tool_use", at.Add(-time.Second), usageOf(1, 1, 0, 0, 0), "tool_use"),
		assistantLines("s1", cwd, "msg_at", "claude-haiku-5-5", "tool_use", at, usageOf(2, 2, 0, 0, 0), "tool_use"),
		assistantLines("s1", cwd, "msg_after", "claude-haiku-5-5", "end_turn", at.Add(time.Second), usageOf(3, 3, 0, 0, 0), "text"),
	)

	got, _ := steps(t, p, 1, map[string]any{"id": "agent-a83", "since": millis(at)})

	if len(got) != 2 || got[0]["id"] != "msg_at" || got[1]["id"] != "msg_after" {
		t.Fatalf("claude.steps since = %v, want msg_at and msg_after", got)
	}
}

func TestClaudeStepsPageALongTranscript(t *testing.T) {
	defer protocol.SetClaudeStepsPage(2000)()
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	var lines [][]transcriptLine
	for i := range 4500 {
		lines = append(lines, assistantLines("s1", "/home/dev/loom", fmt.Sprintf("msg_%05d", i), "claude-sonnet-5-5", "tool_use", at.Add(time.Duration(i)*time.Second), usageOf(1, 1, 0, 0, 0), "text", "tool_use"))
	}
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at, lines...)

	got, pages := steps(t, p, 1, map[string]any{"id": "s1"})

	if len(got) != 4500 || pages != 3 || got[4499]["id"] != "msg_04499" {
		t.Fatalf("claude.steps listed %d steps in %d pages, want 4500 in 3", len(got), pages)
	}
}

func TestClaudeStepsAFullPageFitsInAFrame(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	var lines [][]transcriptLine
	for i := range 20000 {
		lines = append(lines, assistantLines("s1", "/home/dev/loom", fmt.Sprintf("msg_%025d", i), "claude-sonnet-5-5-20261101", "tool_use", at.Add(time.Duration(i)*time.Second), usageOf(123456, 123456, 123456, 1234567, 1234567), "tool_use"))
	}
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at, lines...)

	got, pages := steps(t, p, 1, map[string]any{"id": "s1"})

	if len(got) != 20000 || pages != 1 {
		t.Fatalf("claude.steps listed %d steps in %d pages, want 20000 in one frame", len(got), pages)
	}
}

func TestClaudeStepsOfAnUnknownConversationIsNotFound(t *testing.T) {
	p, _ := claudeBridge(t)

	p.send(map[string]any{"id": 1, "method": "claude.steps", "params": map[string]any{"id": "nope"}})
	reply := p.response(1)

	if code := reply["error"].(map[string]any)["code"]; code != "not_found" {
		t.Fatalf("claude.steps of an unknown conversation = %v, want not_found", reply)
	}
}

func TestClaudeStepsHoldBackAMessageClaudeCodeIsStillWriting(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	cwd := "/home/dev/loom"
	writing := assistantLines("s1", cwd, "msg_writing", "claude-sonnet-5-5", "", at.Add(time.Second), usageOf(5, 1, 0, 0, 0), "thinking")
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at,
		assistantLines("s1", cwd, "msg_done", "claude-sonnet-5-5", "", at, usageOf(1, 1, 0, 0, 0), "tool_use"),
		one(userLine("s1", cwd, at.Add(500*time.Millisecond))),
		writing,
	)

	got, _ := steps(t, p, 1, map[string]any{"id": "s1"})

	if len(got) != 1 || got[0]["id"] != "msg_done" {
		t.Fatalf("claude.steps = %v, want only msg_done, which a line follows", got)
	}
}

func TestClaudeStepsTakeOnlyMessagesAsALineAfterAStepOrItsStart(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	cwd := "/home/dev/loom"
	queued := func(when time.Time) []transcriptLine {
		return one(transcriptLine{"type": "queue-operation", "operation": "enqueue", "sessionId": "s1", "timestamp": when.UTC().Format(time.RFC3339Nano)})
	}
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at,
		one(userLine("s1", cwd, at)),
		queued(at.Add(500*time.Millisecond)),
		assistantLines("s1", cwd, "msg_done", "claude-sonnet-5-5", "end_turn", at.Add(time.Second), usageOf(1, 1, 0, 0, 0), "text"),
		one(userLine("s1", cwd, at.Add(2*time.Second))),
		assistantLines("s1", cwd, "msg_writing", "claude-sonnet-5-5", "", at.Add(3*time.Second), usageOf(5, 1, 0, 0, 0), "thinking"),
		queued(at.Add(4*time.Second)),
	)

	got, _ := steps(t, p, 1, map[string]any{"id": "s1"})

	if len(got) != 1 || got[0]["id"] != "msg_done" || got[0]["startedAt"] != millis(at) {
		t.Fatalf("claude.steps = %v, want only msg_done, started at the prompt", got)
	}
}

// skillLines are what Claude Code 2.1.341 writes when the model loads a skill
// with its Skill tool: the call, its result, and the skill's text, which
// names the call it came from.
func skillLines(session, cwd, toolUseID, skill, text string, at time.Time) []transcriptLine {
	stamp := at.UTC().Format(time.RFC3339Nano)
	return []transcriptLine{
		{"type": "assistant", "sessionId": session, "cwd": cwd, "timestamp": stamp, "message": map[string]any{"id": "msg_" + toolUseID, "model": "claude-opus-5-5", "role": "assistant", "stop_reason": "tool_use", "usage": usageOf(1, 1, 0, 0, 0), "content": []any{map[string]any{"type": "tool_use", "id": toolUseID, "name": "Skill", "input": map[string]any{"skill": skill}}}}},
		{"type": "user", "sessionId": session, "cwd": cwd, "timestamp": stamp, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": toolUseID, "content": "Launching skill: " + skill}}}, "toolUseResult": map[string]any{"success": true, "commandName": skill}},
		{"type": "user", "sessionId": session, "cwd": cwd, "timestamp": stamp, "isMeta": true, "sourceToolUseID": toolUseID, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "text", "text": text}}}},
	}
}

func TestClaudeSkillIsTheTextAToolCallLoaded(t *testing.T) {
	p, projects := claudeBridge(t)
	at := time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	cwd := "/home/dev/loom"
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1.jsonl"), at,
		one(userLine("s1", cwd, at)),
		skillLines("s1", cwd, "toolu_tdd", "tdd", "Base directory for this skill: /skills/tdd\n\n# Test-Driven Development", at),
		skillLines("s1", cwd, "toolu_pr", "pr", "Base directory for this skill: /skills/pr\n\nUse this template", at),
	)
	writeTranscript(t, filepath.Join(projects, "-home-dev-loom", "s1", "subagents", "agent-a83.jsonl"), at,
		skillLines("s1", cwd, "toolu_sub", "review", "Base directory for this skill: /skills/review\n\nReview it", at),
	)

	for toolUseID, want := range map[string]string{
		"toolu_pr":  "Base directory for this skill: /skills/pr\n\nUse this template",
		"toolu_sub": "Base directory for this skill: /skills/review\n\nReview it",
	} {
		got := p.call(1, "claude.skill", map[string]any{"id": "s1", "toolUseId": toolUseID})
		if got["text"] != want {
			t.Fatalf("claude.skill of %s = %v, want %q", toolUseID, got, want)
		}
	}
	if got := p.call(2, "claude.skill", map[string]any{"id": "s1", "toolUseId": "toolu_none"}); got["text"] != nil {
		t.Fatalf("claude.skill of a call that loaded nothing = %v, want no text", got)
	}
}

func TestClaudeSkillOfAnUnknownConversationIsNotFound(t *testing.T) {
	p, _ := claudeBridge(t)

	p.send(map[string]any{"id": 1, "method": "claude.skill", "params": map[string]any{"id": "nope", "toolUseId": "toolu_1"}})
	reply := p.response(1)

	if code := reply["error"].(map[string]any)["code"]; code != "not_found" {
		t.Fatalf("claude.skill of an unknown conversation = %v, want not_found", reply)
	}
}

func writeSkill(t *testing.T, folder string) {
	t.Helper()
	writeFile(t, filepath.Join(folder, "SKILL.md"), "---\nname: "+filepath.Base(folder)+"\n---\n")
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestClaudeSkillsAreTheProjectsThePersonalAndThePluginsOnesByTheirSlashName(t *testing.T) {
	config := t.TempDir()
	checkout := t.TempDir()
	p := startBridgeOn(t, protocol.Machine{Home: t.TempDir(), Environ: []string{"CLAUDE_CONFIG_DIR=" + config}})
	kit := filepath.Join(config, "plugins", "cache", "market", "kit", "1.0.0")
	shared := filepath.Join(config, "plugins", "cache", "market", "shared", "2.0.0")
	elsewhere := filepath.Join(config, "plugins", "cache", "market", "elsewhere", "3.0.0")
	writeSkill(t, filepath.Join(checkout, ".claude", "skills", "release"))
	writeSkill(t, filepath.Join(config, "skills", "no-comment"))
	writeFile(t, filepath.Join(config, "commands", "hello.md"), "Say hello")
	writeFile(t, filepath.Join(kit, ".claude-plugin", "plugin.json"), `{"name":"kit","skills":["./skills/engineering/implement","./skills/review/"]}`)
	writeSkill(t, filepath.Join(kit, "skills", "engineering", "implement"))
	writeSkill(t, filepath.Join(kit, "skills", "review", "code-review"))
	writeSkill(t, filepath.Join(kit, "project-skills", "react"))
	writeSkill(t, filepath.Join(shared, "skills", "deploy"))
	writeSkill(t, filepath.Join(elsewhere, "skills", "other"))
	installed, _ := json.Marshal(map[string]any{"version": 2, "plugins": map[string]any{
		"kit@market":       []any{map[string]any{"scope": "user", "installPath": kit}},
		"shared@market":    []any{map[string]any{"scope": "project", "projectPath": checkout, "installPath": shared}},
		"elsewhere@market": []any{map[string]any{"scope": "local", "projectPath": t.TempDir(), "installPath": elsewhere}},
	}})
	writeFile(t, filepath.Join(config, "plugins", "installed_plugins.json"), string(installed))

	got := p.call(1, "claude.skills", map[string]any{"directory": checkout})["skills"]

	want := []any{
		map[string]any{"name": "kit:code-review", "source": "personal"},
		map[string]any{"name": "kit:implement", "source": "personal"},
		map[string]any{"name": "no-comment", "source": "personal"},
		map[string]any{"name": "release", "source": "project"},
		map[string]any{"name": "shared:deploy", "source": "project"},
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("claude.skills = %v, want %v", got, want)
	}
}

func TestClaudeSkillsAreNoneWithoutAnySkillFolder(t *testing.T) {
	p, _ := claudeBridge(t)

	if got := p.call(1, "claude.skills", map[string]any{"directory": t.TempDir()})["skills"]; fmt.Sprint(got) != "[]" {
		t.Fatalf("claude.skills with no skills = %v, want none", got)
	}
}

func TestClaudeSkillsLeaveOutPluginsWhenTheirListCantBeRead(t *testing.T) {
	home := t.TempDir()
	checkout := t.TempDir()
	p := startBridgeOn(t, protocol.Machine{Home: home})
	writeSkill(t, filepath.Join(checkout, ".claude", "skills", "release"))
	writeFile(t, filepath.Join(home, ".claude", "plugins", "installed_plugins.json"), "{not json")

	got := p.call(1, "claude.skills", map[string]any{"directory": checkout})["skills"]

	if want := []any{map[string]any{"name": "release", "source": "project"}}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("claude.skills = %v, want %v", got, want)
	}
}
