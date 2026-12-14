package mcp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/theholocoder/loom/bridge/leadcall"
)

const (
	LinkMergeRequest = "link_merge_request"
	LinkIssue        = "link_issue"
	RenderHTML       = "render_html"
	AttachFile       = "attach_file"
	ListSessions     = "list_sessions"
	StartSession     = "start_session"
	ReadSession      = "read_session"
	SendMessage      = "send_message"
	StopSession      = "stop_session"
	ArchiveSession   = "archive_session"
	Report           = "report"
)

const maxHTML = 1 << 20

const (
	openCodeClient           = "opencode"
	openCodeScriptInputLimit = 16_000
)

// The MCP version answered when the client asks for none.
const defaultProtocolVersion = "2025-06-18"

type message struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

var tools = []map[string]any{{
	"name":  LinkMergeRequest,
	"title": "Link Merge request",
	"description": "Link a Merge request (a pull request on GitHub) to this Loom Session, so Loom shows it with the Session. " +
		"Call it after opening a Merge request whose source branch isn't this Session's current branch, or when Loom hasn't linked it: " +
		"Loom links the open Merge request on the current branch by itself after each turn. Give its number, or its URL.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"number": map[string]any{"type": "integer", "description": "The Merge request's number on the Forge (12 for !12 or #12)."},
			"url":    map[string]any{"type": "string", "description": "The Merge request's page on the Forge, if no number is given."},
		},
	},
}, {
	"name":  LinkIssue,
	"title": "Link issue",
	"description": "Link an issue on the Forge (GitHub or GitLab) to this Loom Session, in place of any issue it had, so Loom shows it with the Session. " +
		"Call it when the work is for an issue this Session isn't linked to, such as one the user named or one you opened for it. Give its number, or its URL.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"number": map[string]any{"type": "integer", "description": "The issue's number on the Forge (31 for #31)."},
			"url":    map[string]any{"type": "string", "description": "The issue's page on the Forge, if no number is given."},
		},
	},
}, {
	"name":  RenderHTML,
	"title": "Render HTML",
	"description": "Show the user an HTML page in this Loom conversation, live. Use it when seeing or playing with something beats reading about it: a chart, a UI mockup, a diagram, a visual comparison, a small simulation. " +
		"Prefer Markdown for text, code and simple tables. Don't use it to write a file of the project.\n\n" +
		"The page is sandboxed. Inline scripts and styles run, and it can load scripts, styles, fonts, images and data from public https URLs, such as a chart library from a CDN. " +
		"It can't reach localhost, files, cookies or browser storage, open frames or popups, or submit forms: handle button clicks in a script instead of form submits. It can't send anything back to you, so you won't see the page or what the user does in it.\n\n" +
		"It shows about 700px wide and up to 600px high before it scrolls, and the user can enlarge it: lay it out responsively, and avoid vh units. " +
		"Loom sets the colours and fonts of the user's theme, which may be light or dark, with CSS variables to use in place of your own: " +
		"--bg, --panel, --panel2, --line, --text, --muted, --accent, --accent-text, --ok, --wait (a warning), --err, --p1 to --p3 (chart series), --font and --mono. Text and background already use them.\n\n" +
		"<img src> may be the path of an image in the working copy (absolute, or relative to its root) or the temp directory.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"title": map[string]any{"type": "string", "description": "A short name for the page, shown above it."},
			"html":  map[string]any{"type": "string", "description": "The page's HTML, whole or just its body; at most 1 MB (16,000 characters from OpenCode)."},
		},
		"required": []string{"title", "html"},
	},
}, {
	"name":  AttachFile,
	"title": "Attach file",
	"description": "Show the user an image under your answer in this Loom conversation, as they attach files to their messages: a screenshot that proves UI work, or a diagram, chart or image you found or made. " +
		"Loom keeps a copy as the image is when you call it, so you can save the next screenshot to the same path. " +
		"A Markdown image in your text, ![caption](path), shows where you write it and is attached too; use this tool for images that don't belong in the text.\n\n" +
		"The image must be in the working copy (its path absolute, or relative to the working copy's root) or the temp directory: a PNG, JPEG, GIF, WebP or SVG of at most 10 MB. Loom says why if it refuses one.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"path":    map[string]any{"type": "string", "description": "The image's path."},
			"caption": map[string]any{"type": "string", "description": "What it shows, in a few words."},
		},
		"required": []string{"path"},
	},
}}

var leadTools = []map[string]any{{
	"name":  ListSessions,
	"title": "List Sessions",
	"description": "List the Sessions you started as this Lead, each with its id, title, status, what it is waiting on, branch, issue and Merge request. " +
		"You see only your own Sessions, never the user's others.",
	"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
}, {
	"name":  StartSession,
	"title": "Start Session",
	"description": "Start a Session of your own on a piece of work, with a prompt and a title. It starts at once, and Loom tells you what happens to it. " +
		"Its prompt is all it knows: it doesn't see your conversation with the user. " +
		"It runs in your Approval mode, and is refused, saying why, while as many of your Sessions run as Settings allow at once. " +
		"Its result is the Session as list_sessions shows it, with a warning when your working copy holds uncommitted changes the new Session won't have.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"prompt": map[string]any{"type": "string", "description": "What the Session is to do: its first message."},
			"title":  map[string]any{"type": "string", "description": "The Session's title: the work in a few words."},
			"issue":  map[string]any{"type": "string", "description": "An issue of this Project's repository the work is for, by its number (such as 12) or its URL. The Session is linked to it and given its text."},
			"branch": map[string]any{
				"type":    "string",
				"enum":    []string{"new", "lead"},
				"default": "new",
				"description": "Where it works. new: a worktree on a new branch from the base. " +
					"lead: your own working copy, on the branch it has checked out, refused while another of your Sessions is Working there.",
			},
			"base":   map[string]any{"type": "string", "description": "For a new branch, the branch it starts from: your branch if you work in a worktree, else the Project's default branch, unless you name another (origin/<name> for origin's)."},
			"agent":  map[string]any{"type": "string", "description": "The Agent it runs on, such as Claude Code or OpenCode: the Project's unless you pick another."},
			"model":  map[string]any{"type": "string", "description": "The model it runs on, as its Agent names it: the Project's unless you pick another."},
			"effort": map[string]any{"type": "string", "description": "The model's Effort, as its Agent names it: the Project's unless you pick another."},
		},
		"required": []string{"prompt", "title"},
	},
}, {
	"name":  ReadSession,
	"title": "Read Session",
	"description": "Read what one of your Sessions did. By default, a summary: the Session as list_sessions shows it, its last message, its open Highlights, a summary of its changes and its Merge request's state. " +
		"The summary names where its conversation ends, as conversationBefore: pass it as before for the latest turns of its conversation, then each page's own before for older ones.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"session": sessionProperty,
			"before":  map[string]any{"type": "integer", "description": "Read the turns of its conversation before this point, newest last, as conversationBefore or a page's before gives it. Leave it out for the summary."},
		},
		"required": []string{"session"},
	},
}, {
	"name":  SendMessage,
	"title": "Send Message",
	"description": "Send one of your Sessions a message, queued as the user's are: it never interrupts a run, and the Session reads it once its run ends, or at once if it is not running. " +
		"Use it to pass on review feedback or ask for fixes. Its result is the Session as list_sessions shows it, and whether the message was sent or queued.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"session": sessionProperty,
			"message": map[string]any{"type": "string", "description": "What to tell the Session."},
		},
		"required": []string{"session", "message"},
	},
}, {
	"name":        StopSession,
	"title":       "Stop Session",
	"description": "Stop one of your Sessions' run, as the user's Stop does, for work gone astray. Its result is the Session as list_sessions shows it: a run being stopped may still show working for a moment.",
	"inputSchema": sessionOnly,
}, {
	"name":  ArchiveSession,
	"title": "Archive Session",
	"description": "Archive one of your Sessions whose work is done or no longer wanted, as the user's Archive does. " +
		"Loom holds it back while its worktree has unsaved work (uncommitted changes, or commits on no remote), saying so: commit or push what you need, or ask the user.",
	"inputSchema": sessionOnly,
}, {
	"name":  Report,
	"title": "Report",
	"description": "On a turn Lead notifications started, tell Loom how much it needs the user, with a one-line note. " +
		"Loom shows the turn by it: none and update fold into a quiet log of updates under the note, and needs shows your message in full, marked as needing the user. " +
		"Write your message as usual; call this once, before you end the turn. It is refused on a turn that answers the user's own message, which the user always sees in full.",
	"inputSchema": map[string]any{
		"type": "object",
		"properties": map[string]any{
			"attention": map[string]any{
				"type": "string",
				"enum": []string{"none", "update", "needs"},
				"description": "none: you handled it, and there is nothing to tell the user. " +
					"update: progress worth a line, with nothing for the user to do. " +
					"needs: the user must decide, answer or act.",
			},
			"note": map[string]any{"type": "string", "description": "The turn in one short line, such as \"Fixes written; full suite running.\" or \"Should Session 103 look into usage.test.ts before a PR?\"."},
		},
		"required": []string{"attention", "note"},
	},
}}

var sessionProperty = map[string]any{"type": "integer", "description": "The Session's id, as list_sessions gives it."}

var sessionOnly = map[string]any{
	"type":       "object",
	"properties": map[string]any{"session": sessionProperty},
	"required":   []string{"session"},
}

func isLeadTool(name string) bool {
	for _, tool := range leadTools {
		if tool["name"] == name {
			return true
		}
	}
	return false
}

// What each tool links, as its results name it, and what Loom does with it.
var linked = map[string]struct{ what, then string }{
	LinkMergeRequest: {"Merge request", "Loom checks Merge request %s on the Forge and links it to this Session if it is open; the user sees if it isn't."},
	LinkIssue:        {"issue", "Loom checks issue %s on the Forge and links it to this Session if it is one of this repository's issues; the user sees if it isn't."},
}

type Config struct {
	Version      string
	Instructions string
	Loom         Loom
	Lead         bool
}

// Loom is where to send the calls Loom answers itself, through the
// Environment's bridge, and the Session's token they are sent with.
type Loom struct {
	Address       string
	Token         string
	AnswerTimeout time.Duration
}

func (l Loom) answers() bool {
	return l.Address != "" && l.Token != ""
}

func (c Config) isLead() bool {
	return c.Lead && c.Loom.answers()
}

func ConfigFromEnv(version string, getenv func(string) string) Config {
	return Config{
		Version:      version,
		Instructions: getenv("LOOM_MCP_INSTRUCTIONS"),
		Loom:         Loom{Address: getenv("LOOM_BRIDGE_ADDRESS"), Token: getenv("LOOM_SESSION_TOKEN"), AnswerTimeout: millisecondsIn(getenv("LOOM_CALL_TIMEOUT_MS"))},
		Lead:         getenv("LOOM_LEAD") == "1",
	}
}

func millisecondsIn(value string) time.Duration {
	ms, err := strconv.ParseInt(value, 10, 64)
	if err != nil || ms <= 0 {
		return 0
	}
	return time.Duration(ms) * time.Millisecond
}

// Serve answers MCP requests read from r on w until r ends, returning nil
// then; config.Version is the Client's.
func Serve(r io.Reader, w io.Writer, config Config) error {
	reader := bufio.NewReader(r)
	s := &server{out: json.NewEncoder(w), config: config}
	for {
		line, err := reader.ReadBytes('\n')
		if len(strings.TrimSpace(string(line))) > 0 {
			if writeErr := s.handle(line); writeErr != nil {
				return writeErr
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

type server struct {
	writing sync.Mutex
	out     *json.Encoder
	config  Config
	client  string
}

func (s *server) write(message any) error {
	s.writing.Lock()
	defer s.writing.Unlock()
	return s.out.Encode(message)
}

func (s *server) handle(line []byte) error {
	var m message
	if err := json.Unmarshal(line, &m); err != nil {
		return s.write(map[string]any{"jsonrpc": "2.0", "id": nil, "error": rpcError{-32700, "parse error"}})
	}
	// A notification (no id) is never answered.
	if len(m.ID) == 0 || string(m.ID) == "null" {
		return nil
	}
	reply := func(result any, err *rpcError) error {
		response := map[string]any{"jsonrpc": "2.0", "id": m.ID}
		if err != nil {
			response["error"] = err
		} else {
			response["result"] = result
		}
		return s.write(response)
	}
	switch m.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
			ClientInfo      struct {
				Name string `json:"name"`
			} `json:"clientInfo"`
		}
		_ = json.Unmarshal(m.Params, &params)
		s.client = params.ClientInfo.Name
		agreed := params.ProtocolVersion
		if agreed == "" {
			agreed = defaultProtocolVersion
		}
		result := map[string]any{
			"protocolVersion": agreed,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "loom", "version": s.config.Version},
		}
		if s.config.Instructions != "" {
			result["instructions"] = s.config.Instructions
		}
		return reply(result, nil)
	case "ping":
		return reply(map[string]any{}, nil)
	case "tools/list":
		listed := tools
		if s.config.isLead() {
			listed = append(append([]map[string]any{}, tools...), leadTools...)
		}
		return reply(map[string]any{"tools": listed}, nil)
	case "tools/call":
		var call struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(m.Params, &call); err != nil {
			return reply(nil, invalidParams(err))
		}
		if call.Name == AttachFile && !s.config.Loom.answers() {
			answer := leadcall.Disconnected(call.Name)
			return reply(toolResult(answer.Text, answer.IsError), nil)
		}
		if call.Name == AttachFile || (s.config.isLead() && isLeadTool(call.Name)) {
			go func() {
				loom := s.config.Loom
				answer := leadcall.Ask(loom.Address, leadcall.Call{Token: loom.Token, Tool: call.Name, Arguments: call.Arguments, TimeoutMs: loom.AnswerTimeout.Milliseconds()})
				_ = reply(toolResult(answer.Text, answer.IsError), nil)
			}()
			return nil
		}
		var arguments struct {
			Number json.Number `json:"number"`
			URL    string      `json:"url"`
			Title  string      `json:"title"`
			HTML   string      `json:"html"`
		}
		if len(call.Arguments) > 0 {
			if err := json.Unmarshal(call.Arguments, &arguments); err != nil {
				return reply(nil, invalidParams(err))
			}
		}
		if call.Name == RenderHTML {
			return reply(s.renderHTML(arguments.Title, arguments.HTML), nil)
		}
		tool, known := linked[call.Name]
		if !known {
			return reply(nil, &rpcError{-32602, fmt.Sprintf("unknown tool %q", call.Name)})
		}
		which := arguments.Number.String()
		if which == "" {
			which = strings.TrimSpace(arguments.URL)
		}
		if which == "" {
			return reply(toolResult(fmt.Sprintf("Give the %s's number, or its URL.", tool.what), true), nil)
		}
		return reply(toolResult(fmt.Sprintf(tool.then, which), false), nil)
	default:
		return reply(nil, &rpcError{-32601, fmt.Sprintf("method not found: %s", m.Method)})
	}
}

func invalidParams(err error) *rpcError {
	return &rpcError{-32602, "invalid params: " + err.Error()}
}

func toolResult(text string, isError bool) map[string]any {
	return map[string]any{"content": []map[string]any{{"type": "text", "text": text}}, "isError": isError}
}

func (s *server) renderHTML(title, html string) map[string]any {
	switch {
	case strings.TrimSpace(title) == "":
		return toolResult("Give the page a title.", true)
	case strings.TrimSpace(html) == "":
		return toolResult("Give the page's html.", true)
	case len(html) > maxHTML:
		return toolResult(fmt.Sprintf("The html is %d bytes, over the limit of %d. Load libraries from a CDN rather than inlining them, and name local images by their path in <img src>.", len(html), maxHTML), true)
	case s.client == openCodeClient && len(utf16.Encode([]rune(html))) > openCodeScriptInputLimit:
		return toolResult(fmt.Sprintf("The html is over the %d characters OpenCode can pass to Loom. Make the page smaller: load libraries and data from public URLs, generate repeated markup in a script, or split it into several pages.", openCodeScriptInputLimit), true)
	}
	return toolResult("Loom shows the page to the user, in the conversation. Don't describe it or repeat what it says.", false)
}
