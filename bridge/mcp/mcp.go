// Package mcp is Loom's own MCP server, which agents run over stdio as
// `loom-bridge mcp`: newline-delimited JSON-RPC 2.0, as MCP's stdio transport
// is. Its tools, link_merge_request, link_issue and render_html, do nothing
// themselves: Loom sees the agent call them, as it sees every tool call, and
// links the Merge request or issue the call names to the Session once it has
// checked it on the Forge, or shows the page in the Session's conversation.
// A Lead's tools, listed only when Loom names a Lead in the env, are answered
// by the Client instead, through the Environment's bridge (package leadcall).
package mcp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/theholocoder/loom/bridge/leadcall"
)

// LinkMergeRequest, LinkIssue and RenderHTML are the tools' names; agents prefix them
// with the server's (`loom`), as OpenCode does: `loom_link_merge_request`.
const (
	LinkMergeRequest = "link_merge_request"
	LinkIssue        = "link_issue"
	RenderHTML       = "render_html"
	ListSessions     = "list_sessions"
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
}}

var leadTools = []map[string]any{{
	"name":  ListSessions,
	"title": "List Sessions",
	"description": "List the Sessions you started as this Lead, each with its id, title, status, branch and Merge request. " +
		"You see only your own Sessions, never the user's others.",
	"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
}}

var leadToolNames = map[string]bool{ListSessions: true}

// What each tool links, as its results name it, and what Loom does with it.
var linked = map[string]struct{ what, then string }{
	LinkMergeRequest: {"Merge request", "Loom checks Merge request %s on the Forge and links it to this Session if it is open; the user sees if it isn't."},
	LinkIssue:        {"issue", "Loom checks issue %s on the Forge and links it to this Session if it is one of this repository's issues; the user sees if it isn't."},
}

type Config struct {
	Version      string
	Instructions string
	Lead         Lead
}

type Lead struct {
	Address string
	Token   string
}

func (l Lead) named() bool {
	return l.Address != "" && l.Token != ""
}

func ConfigFromEnv(version string, getenv func(string) string) Config {
	return Config{
		Version:      version,
		Instructions: getenv("LOOM_MCP_INSTRUCTIONS"),
		Lead:         Lead{Address: getenv("LOOM_BRIDGE_ADDRESS"), Token: getenv("LOOM_LEAD_TOKEN")},
	}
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
		if s.config.Lead.named() {
			listed = append(append([]map[string]any{}, tools...), leadTools...)
		}
		return reply(map[string]any{"tools": listed}, nil)
	case "tools/call":
		var call struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(m.Params, &call); err != nil {
			return reply(nil, &rpcError{-32602, "invalid params: " + err.Error()})
		}
		if s.config.Lead.named() && leadToolNames[call.Name] {
			go func() {
				answer := leadcall.Ask(s.config.Lead.Address, leadcall.Call{Token: s.config.Lead.Token, Tool: call.Name, Arguments: call.Arguments})
				_ = reply(toolResult(answer.Text, answer.IsError), nil)
			}()
			return nil
		}
		var params struct {
			Name      string `json:"name"`
			Arguments struct {
				Number json.Number `json:"number"`
				URL    string      `json:"url"`
				Title  string      `json:"title"`
				HTML   string      `json:"html"`
			} `json:"arguments"`
		}
		if err := json.Unmarshal(m.Params, &params); err != nil {
			return reply(nil, &rpcError{-32602, "invalid params: " + err.Error()})
		}
		if params.Name == RenderHTML {
			return reply(s.renderHTML(params.Arguments.Title, params.Arguments.HTML), nil)
		}
		tool, known := linked[params.Name]
		if !known {
			return reply(nil, &rpcError{-32602, fmt.Sprintf("unknown tool %q", params.Name)})
		}
		which := params.Arguments.Number.String()
		if which == "" {
			which = strings.TrimSpace(params.Arguments.URL)
		}
		if which == "" {
			return reply(toolResult(fmt.Sprintf("Give the %s's number, or its URL.", tool.what), true), nil)
		}
		return reply(toolResult(fmt.Sprintf(tool.then, which), false), nil)
	default:
		return reply(nil, &rpcError{-32601, fmt.Sprintf("method not found: %s", m.Method)})
	}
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
