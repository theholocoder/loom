package protocol

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

// Claude Code keeps a transcript of each conversation, a JSONL file under
// its config folder's projects/<folder>/: <session id>.jsonl for a session,
// and agent-<agent id>.jsonl for a Subagent, in <session id>/subagents/ (or,
// as older versions kept them, beside the session's). Loom counts usage
// from them (ADR 0012), here, as they outgrow what `exec` passes on.

// maxConversationsPage bounds the conversations one answer lists: about 250
// bytes each, well under MaxFrameSize.
const maxConversationsPage = 2000

// stepsPage bounds the steps one answer lists: about 250 bytes each, so a
// page is about 5 MB, under MaxFrameSize. Each page reads the transcript
// again: few pages keep a long one cheap. A variable for tests.
var stepsPage = 20000

// maxHeadLines bounds how far into a transcript its folder and start are
// looked for.
const maxHeadLines = 200

// maxTranscriptLine bounds a transcript line the bridge reads: a longer one
// (a huge tool output) is skipped.
const maxTranscriptLine = 32 << 20

type conversationCursor struct {
	UpdatedAt int64  `json:"updatedAt"`
	ID        string `json:"id"`
}

type claudeConversationsParams struct {
	// Since, in ms since the epoch, leaves out transcripts last changed before it.
	Since *int64 `json:"since,omitempty"`
	// After is where the previous page ended.
	After *conversationCursor `json:"after,omitempty"`
}

type claudeConversation struct {
	ID        string `json:"id"`
	ParentID  string `json:"parentId,omitempty"`
	Directory string `json:"directory,omitempty"`
	UpdatedAt int64  `json:"updatedAt"`
	CreatedAt *int64 `json:"createdAt,omitempty"`
}

type claudeConversationsResult struct {
	Conversations []claudeConversation `json:"conversations"`
	// Next, when there are more, is the After of the next page.
	Next *conversationCursor `json:"next,omitempty"`
}

// transcript is a transcript file found under the projects folder.
type transcript struct {
	path      string
	id        string
	parentID  string
	subagent  bool
	updatedAt int64
}

func claudeProjects(env shellenv.Env, home string) string {
	if dir := env.Get("CLAUDE_CONFIG_DIR"); dir != "" {
		return filepath.Join(dir, "projects")
	}
	return filepath.Join(home, ".claude", "projects")
}

// claudeConversations lists Claude Code's conversations changed since a
// time, least recently changed first, a page at a time.
func claudeConversations(env shellenv.Env, home string, params claudeConversationsParams) (*claudeConversationsResult, *Error) {
	found, err := transcripts(claudeProjects(env, home))
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	var listed []transcript
	for _, t := range found {
		if params.Since != nil && t.updatedAt < *params.Since {
			continue
		}
		if a := params.After; a != nil && (t.updatedAt < a.UpdatedAt || (t.updatedAt == a.UpdatedAt && t.id <= a.ID)) {
			continue
		}
		listed = append(listed, t)
	}
	sort.Slice(listed, func(i, j int) bool {
		if listed[i].updatedAt != listed[j].updatedAt {
			return listed[i].updatedAt < listed[j].updatedAt
		}
		return listed[i].id < listed[j].id
	})
	result := &claudeConversationsResult{Conversations: []claudeConversation{}}
	if len(listed) > maxConversationsPage {
		listed = listed[:maxConversationsPage]
		last := listed[len(listed)-1]
		result.Next = &conversationCursor{UpdatedAt: last.updatedAt, ID: last.id}
	}
	for _, t := range listed {
		result.Conversations = append(result.Conversations, conversationOf(t))
	}
	return result, nil
}

// transcripts finds every transcript under projects: none when there is no
// such folder.
func transcripts(projects string) ([]transcript, error) {
	folders, err := os.ReadDir(projects)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var found []transcript
	for _, folder := range folders {
		if !folder.IsDir() {
			continue
		}
		dir := filepath.Join(projects, folder.Name())
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				subagents, _ := os.ReadDir(filepath.Join(dir, entry.Name(), "subagents"))
				for _, sub := range subagents {
					if t, ok := transcriptAt(filepath.Join(dir, entry.Name(), "subagents"), sub); ok {
						t.subagent, t.parentID = true, entry.Name()
						found = append(found, t)
					}
				}
				continue
			}
			if t, ok := transcriptAt(dir, entry); ok {
				t.subagent = strings.HasPrefix(t.id, "agent-")
				found = append(found, t)
			}
		}
	}
	return found, nil
}

func transcriptAt(dir string, entry fs.DirEntry) (transcript, bool) {
	id, isTranscript := strings.CutSuffix(entry.Name(), ".jsonl")
	if !isTranscript || id == "" || !entry.Type().IsRegular() {
		return transcript{}, false
	}
	info, err := entry.Info()
	if err != nil {
		return transcript{}, false
	}
	return transcript{path: filepath.Join(dir, entry.Name()), id: id, updatedAt: info.ModTime().UnixMilli()}, true
}

// headLine is what the start of a transcript tells of it.
type headLine struct {
	SessionID string `json:"sessionId"`
	Cwd       string `json:"cwd"`
	Timestamp string `json:"timestamp"`
}

// conversationOf reads the start of a transcript for its folder, when it
// started and, for a Subagent's kept beside its session's, that session.
func conversationOf(t transcript) claudeConversation {
	c := claudeConversation{ID: t.id, ParentID: t.parentID, UpdatedAt: t.updatedAt}
	file, err := os.Open(t.path)
	if err != nil {
		return c
	}
	defer file.Close()
	read := 0
	eachLine(file, func(line []byte) bool {
		read++
		var head headLine
		if json.Unmarshal(line, &head) != nil {
			return read < maxHeadLines
		}
		if c.Directory == "" {
			c.Directory = head.Cwd
		}
		if c.CreatedAt == nil {
			if at, ok := millisOf(head.Timestamp); ok {
				c.CreatedAt = &at
			}
		}
		if t.subagent && c.ParentID == "" && head.SessionID != t.id {
			c.ParentID = head.SessionID
		}
		done := c.Directory != "" && c.CreatedAt != nil && (!t.subagent || c.ParentID != "")
		return !done && read < maxHeadLines
	})
	return c
}

func millisOf(timestamp string) (int64, bool) {
	if timestamp == "" {
		return 0, false
	}
	at, err := time.Parse(time.RFC3339Nano, timestamp)
	if err != nil {
		return 0, false
	}
	return at.UnixMilli(), true
}

// eachLine gives each line of r to each, without its newline, until each
// returns false or r ends. A line longer than maxTranscriptLine is skipped.
func eachLine(r io.Reader, each func(line []byte) bool) {
	reader := bufio.NewReaderSize(r, 64<<10)
	var long []byte
	tooLong := false
	for {
		chunk, err := reader.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			if !tooLong {
				long = append(long, chunk...)
				if len(long) > maxTranscriptLine {
					long, tooLong = nil, true
				}
			}
			continue
		}
		line := chunk
		if len(long) > 0 {
			line = append(long, chunk...)
		}
		skip := tooLong
		long, tooLong = nil, false
		line = bytes.TrimRight(line, "\r\n")
		if !skip && len(line) > 0 && !each(line) {
			return
		}
		if err != nil {
			return
		}
	}
}

type claudeStepsParams struct {
	// ID is the conversation's, as claude.conversations lists it.
	ID string `json:"id"`
	// Since, in ms since the epoch, leaves out steps from before it.
	Since *int64 `json:"since,omitempty"`
	// After is how many of the steps the previous pages listed.
	After int `json:"after,omitempty"`
}

type claudeTokens struct {
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	Reasoning  int64 `json:"reasoning"`
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
}

// claudeStep is one API message: one model call.
type claudeStep struct {
	ID        string       `json:"id"`
	At        int64        `json:"at"`
	StartedAt *int64       `json:"startedAt,omitempty"`
	EndsRun   bool         `json:"endsRun"`
	Model     string       `json:"model,omitempty"`
	Tokens    claudeTokens `json:"tokens"`
}

type claudeStepsResult struct {
	Steps []claudeStep `json:"steps"`
	// Next, when there are more, is the After of the next page.
	Next *int `json:"next,omitempty"`
}

// transcriptLine is what a transcript line tells of a step: only what the
// bridge reads.
type transcriptLine struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Message   *struct {
		ID         string `json:"id"`
		Model      string `json:"model"`
		StopReason string `json:"stop_reason"`
		Usage      *struct {
			Input      int64 `json:"input_tokens"`
			Output     int64 `json:"output_tokens"`
			CacheRead  int64 `json:"cache_read_input_tokens"`
			CacheWrite int64 `json:"cache_creation_input_tokens"`
			Details    struct {
				Thinking int64 `json:"thinking_tokens"`
			} `json:"output_tokens_details"`
		} `json:"usage"`
		// Content is its blocks, or a user's text.
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

// stepRead is a step as its lines are read: whether it is complete yet, and
// whether it used tools.
type stepRead struct {
	claudeStep
	stop      string
	usedTools bool
	followed  bool
}

// syntheticModel is the model Claude Code names for messages it makes up
// itself, such as an API error's: no model call.
const syntheticModel = "<synthetic>"

// claudeSteps lists a conversation's steps from since on, in the order it
// took them, a page at a time. Claude Code writes a line per content block,
// each with the message's usage: a step is one message, by its id, at the
// time of its first line, started when the message before it (the prompt, a
// tool's result) was written. Lines that aren't messages are passed over. A
// step ends its run unless it stopped to use tools. One Claude Code may still
// be writing (no stop reason, and no message after it) is left for the next
// reading, so it is counted once, whole.
func claudeSteps(env shellenv.Env, home string, params claudeStepsParams) (*claudeStepsResult, *Error) {
	if !isConversationID(params.ID) {
		return nil, &Error{Code: "bad_params", Message: "claude.steps needs a conversation id"}
	}
	path, failure := transcriptOf(claudeProjects(env, home), params.ID)
	if failure != nil {
		return nil, failure
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	defer file.Close()
	var read []stepRead
	byID := map[string]int{}
	var previous *int64
	latest := -1
	eachLine(file, func(raw []byte) bool {
		var line transcriptLine
		if json.Unmarshal(raw, &line) != nil {
			return true
		}
		if line.Type != "user" && line.Type != "assistant" {
			return true
		}
		at, timed := millisOf(line.Timestamp)
		m := line.Message
		isStep := line.Type == "assistant" && m != nil && m.ID != "" && m.Usage != nil && m.Model != syntheticModel && timed
		if latest >= 0 && (!isStep || read[latest].ID != m.ID) {
			read[latest].followed = true
		}
		if isStep {
			reasoning := min(max(m.Usage.Details.Thinking, 0), m.Usage.Output)
			tokens := claudeTokens{Input: m.Usage.Input, Output: m.Usage.Output - reasoning, Reasoning: reasoning, CacheRead: m.Usage.CacheRead, CacheWrite: m.Usage.CacheWrite}
			i, seen := byID[m.ID]
			if !seen {
				i = len(read)
				byID[m.ID] = i
				read = append(read, stepRead{claudeStep: claudeStep{ID: m.ID, At: at, StartedAt: previous, Model: m.Model}})
			}
			step := &read[i]
			step.Tokens = largest(step.Tokens, tokens)
			if m.StopReason != "" {
				step.stop = m.StopReason
			}
			var blocks []struct {
				Type string `json:"type"`
			}
			_ = json.Unmarshal(m.Content, &blocks)
			for _, block := range blocks {
				step.usedTools = step.usedTools || block.Type == "tool_use"
			}
			latest = i
		}
		if timed {
			previous = &at
		}
		return true
	})
	var listed []claudeStep
	for _, step := range read {
		if step.stop == "" && !step.followed {
			continue
		}
		if params.Since == nil || step.At >= *params.Since {
			step.EndsRun = step.stop != "tool_use" && (step.stop != "" || !step.usedTools)
			listed = append(listed, step.claudeStep)
		}
	}
	result := &claudeStepsResult{Steps: []claudeStep{}}
	if params.After < len(listed) {
		listed = listed[max(params.After, 0):]
	} else {
		listed = nil
	}
	if len(listed) > stepsPage {
		listed = listed[:stepsPage]
		next := params.After + stepsPage
		result.Next = &next
	}
	result.Steps = append(result.Steps, listed...)
	return result, nil
}

// isConversationID is whether id can name a transcript: nothing that would
// reach outside the projects folder or match more than one.
func isConversationID(id string) bool {
	return id != "" && !strings.ContainsAny(id, `/\*?[`) && id != "." && id != ".."
}

// transcriptOf is where the conversation id's transcript is.
func transcriptOf(projects, id string) (string, *Error) {
	for _, pattern := range []string{filepath.Join(projects, "*", id+".jsonl"), filepath.Join(projects, "*", "*", "subagents", id+".jsonl")} {
		if found, _ := filepath.Glob(pattern); len(found) > 0 {
			return found[0], nil
		}
	}
	return "", &Error{Code: "not_found", Message: "Claude Code has no transcript of conversation " + id}
}

func largest(a, b claudeTokens) claudeTokens {
	return claudeTokens{Input: max(a.Input, b.Input), Output: max(a.Output, b.Output), Reasoning: max(a.Reasoning, b.Reasoning), CacheRead: max(a.CacheRead, b.CacheRead), CacheWrite: max(a.CacheWrite, b.CacheWrite)}
}

type claudeSkillParams struct {
	// ID is the session's conversation, as claude.conversations lists it.
	ID string `json:"id"`
	// ToolUseID is the Skill tool call's.
	ToolUseID string `json:"toolUseId"`
}

type claudeSkillResult struct {
	// Text is the skill's text as the model was given it: none when the call
	// loaded none, as when it failed.
	Text *string `json:"text,omitempty"`
}

// skillLine is what a transcript line tells of a skill's text: Claude Code
// writes it as a user message of its own, after the Skill call's result,
// naming that call.
type skillLine struct {
	IsMeta          bool   `json:"isMeta"`
	SourceToolUseID string `json:"sourceToolUseID"`
	Message         *struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

// claudeSkill finds the text a Skill tool call loaded, in the session's
// transcript or one of its Subagents'.
func claudeSkill(env shellenv.Env, home string, params claudeSkillParams) (*claudeSkillResult, *Error) {
	if !isConversationID(params.ID) || params.ToolUseID == "" {
		return nil, &Error{Code: "bad_params", Message: "claude.skill needs a conversation id and a tool call id"}
	}
	projects := claudeProjects(env, home)
	path, failure := transcriptOf(projects, params.ID)
	if failure != nil {
		return nil, failure
	}
	subagents, _ := filepath.Glob(filepath.Join(filepath.Dir(path), params.ID, "subagents", "*.jsonl"))
	for _, candidate := range append([]string{path}, subagents...) {
		if text, ok := skillTextIn(candidate, params.ToolUseID); ok {
			return &claudeSkillResult{Text: &text}, nil
		}
	}
	return &claudeSkillResult{}, nil
}

// skillTextIn finds the skill text the tool call loaded in one transcript,
// looking only into lines that name the call.
func skillTextIn(path string, toolUseID string) (string, bool) {
	file, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer file.Close()
	var text string
	found := false
	eachLine(file, func(raw []byte) bool {
		if !bytes.Contains(raw, []byte(toolUseID)) {
			return true
		}
		var line skillLine
		if json.Unmarshal(raw, &line) != nil || !line.IsMeta || line.SourceToolUseID != toolUseID || line.Message == nil {
			return true
		}
		text, found = contentText(line.Message.Content), true
		return false
	})
	return text, found
}

// contentText is a message's text: its content if a string, else its text
// blocks', one after another.
func contentText(content json.RawMessage) string {
	var text string
	if json.Unmarshal(content, &text) == nil {
		return text
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	_ = json.Unmarshal(content, &blocks)
	var parts []string
	for _, block := range blocks {
		if block.Type == "text" {
			parts = append(parts, block.Text)
		}
	}
	return strings.Join(parts, "\n\n")
}
