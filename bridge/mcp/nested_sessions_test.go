package mcp_test

import (
	"encoding/json"
	"fmt"
	"net"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/leadcall"
	"github.com/theholocoder/loom/bridge/mcp"
)

func toolNames(c *client) []string {
	c.t.Helper()
	c.send(map[string]any{"id": "list", "method": "tools/list"})
	var names []string
	for _, tool := range c.receive()["result"].(map[string]any)["tools"].([]any) {
		names = append(names, tool.(map[string]any)["name"].(string))
	}
	return names
}

func TestListsTheNestedSessionToolsOnlyWhenTheEnvTurnsThemOn(t *testing.T) {
	session := mcp.Loom{Address: "127.0.0.1:1", Token: "session-token"}
	for _, tc := range []struct {
		config mcp.Config
		want   string
	}{
		{mcp.Config{}, "[link_merge_request link_issue render_html show_image babysit_merge_request]"},
		{mcp.Config{Loom: session}, "[link_merge_request link_issue render_html show_image babysit_merge_request]"},
		{mcp.Config{NestedSessions: true}, "[link_merge_request link_issue render_html show_image babysit_merge_request]"},
		{mcp.Config{Loom: mcp.Loom{Token: "session-token"}, NestedSessions: true}, "[link_merge_request link_issue render_html show_image babysit_merge_request]"},
		{mcp.Config{Loom: session, NestedSessions: true}, "[link_merge_request link_issue render_html show_image babysit_merge_request list_sessions start_session read_session send_message stop_session archive_session report]"},
	} {
		tc.config.Version = "1.2.3"
		c := startWith(t, tc.config)
		if names := fmt.Sprint(toolNames(c)); names != tc.want {
			t.Errorf("%+v: tools = %v, want %v", tc.config, names, tc.want)
		}
	}
}

func nestedSessionTool(t *testing.T, name string) map[string]any {
	t.Helper()
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: "127.0.0.1:1", Token: "session-token"}, NestedSessions: true})
	c.send(map[string]any{"id": "list", "method": "tools/list"})
	for _, tool := range c.receive()["result"].(map[string]any)["tools"].([]any) {
		if tool.(map[string]any)["name"] == name {
			return tool.(map[string]any)
		}
	}
	t.Fatalf("no %s listed", name)
	return nil
}

func TestListsStartSessionTakingAPromptAndATitleAndOptionallyWhereAndOnWhatItRuns(t *testing.T) {
	schema := nestedSessionTool(t, "start_session")["inputSchema"].(map[string]any)
	properties := schema["properties"].(map[string]any)

	if required := fmt.Sprint(schema["required"]); required != "[prompt title]" {
		t.Errorf("required = %v", required)
	}
	if names := propertyNames(schema); names != "[agent base branch effort issue model prompt title]" {
		t.Errorf("properties = %v", names)
	}
	if branch := properties["branch"].(map[string]any); fmt.Sprint(branch["enum"]) != "[new here]" || branch["default"] != "new" {
		t.Errorf("branch = %v, want new or here, new by default", branch)
	}
}

func propertyNames(schema map[string]any) string {
	var names []string
	for name := range schema["properties"].(map[string]any) {
		names = append(names, name)
	}
	sort.Strings(names)
	return fmt.Sprint(names)
}

func TestListsTheToolsThatDriveOneOfItsSessionsTakingTheSessionsID(t *testing.T) {
	for _, tc := range []struct{ tool, properties, required string }{
		{"read_session", "[before session]", "[session]"},
		{"send_message", "[message session]", "[session message]"},
		{"stop_session", "[session]", "[session]"},
		{"archive_session", "[session]", "[session]"},
	} {
		schema := nestedSessionTool(t, tc.tool)["inputSchema"].(map[string]any)
		if names := propertyNames(schema); names != tc.properties {
			t.Errorf("%s: properties = %v, want %v", tc.tool, names, tc.properties)
		}
		if required := fmt.Sprint(schema["required"]); required != tc.required {
			t.Errorf("%s: required = %v, want %v", tc.tool, required, tc.required)
		}
		if session := schema["properties"].(map[string]any)["session"].(map[string]any); session["type"] != "integer" {
			t.Errorf("%s: session = %v, want an integer", tc.tool, session)
		}
	}
}

func TestListsReportTakingHowMuchTheTurnNeedsTheUserAndANote(t *testing.T) {
	schema := nestedSessionTool(t, "report")["inputSchema"].(map[string]any)

	if names := propertyNames(schema); names != "[attention note]" {
		t.Errorf("properties = %v", names)
	}
	if required := fmt.Sprint(schema["required"]); required != "[attention note]" {
		t.Errorf("required = %v", required)
	}
	if attention := schema["properties"].(map[string]any)["attention"].(map[string]any); fmt.Sprint(attention["enum"]) != "[none update needs]" {
		t.Errorf("attention = %v, want none, update or needs", attention)
	}
}

func TestAReportCallIsRelayedWithItsArguments(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"{}","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, NestedSessions: true})

	callText(t, c, "report", map[string]any{"attention": "needs", "note": "Pick the cart API."})

	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Tool != "report" || arguments["attention"] != "needs" || arguments["note"] != "Pick the cart API." {
		t.Errorf("relayed %+v", call)
	}
}

func TestASendMessageCallIsRelayedWithItsArguments(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"{\"id\":7}","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, NestedSessions: true})

	callText(t, c, "send_message", map[string]any{"session": 7, "message": "Fix the failing test."})

	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Tool != "send_message" || arguments["session"] != float64(7) || arguments["message"] != "Fix the failing test." {
		t.Errorf("relayed %+v", call)
	}
}

func TestAStartSessionCallIsRelayedWithItsArguments(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"{\"id\":7}","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, NestedSessions: true})

	text, isError := callText(t, c, "start_session", map[string]any{"prompt": "Spec the checkout steps", "title": "Checkout spec", "branch": "here"})

	if text != `{"id":7}` || isError {
		t.Errorf("result = %q (isError %v)", text, isError)
	}
	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Tool != "start_session" || arguments["branch"] != "here" || arguments["title"] != "Checkout spec" {
		t.Errorf("relayed %+v", call)
	}
}

func TestConfigFromEnvTakesTheBridgesAddressTheSessionsTokenAndWhetherNestedSessionsAreOn(t *testing.T) {
	env := map[string]string{"LOOM_BRIDGE_ADDRESS": "127.0.0.1:4000", "LOOM_SESSION_TOKEN": "session-token", "LOOM_CALL_TIMEOUT_MS": "480000", "LOOM_NESTED_SESSIONS": "1"}
	config := mcp.ConfigFromEnv("1.2.3", func(name string) string { return env[name] })

	if config.Loom != (mcp.Loom{Address: "127.0.0.1:4000", Token: "session-token", AnswerTimeout: 8 * time.Minute}) || !config.NestedSessions {
		t.Errorf("config = %+v", config)
	}
}

func TestListsShowImageForClaudeCodeToLoadUpFrontSayingWhenToUseIt(t *testing.T) {
	tool := nestedSessionTool(t, "show_image")
	meta, _ := tool["_meta"].(map[string]any)
	if loaded := meta["anthropic/alwaysLoad"]; loaded != true {
		t.Errorf("_meta anthropic/alwaysLoad = %v, want true", loaded)
	}
	if description := tool["description"].(string); !strings.HasPrefix(description, "Whenever you would give the user an image's path") {
		t.Errorf("description = %q", description)
	}
}

func TestAShowImageCallIsRelayedForAnySession(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"Loom shows home.png to the user.","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}})

	text, isError := callText(t, c, "show_image", map[string]any{"path": "shots/home.png", "caption": "The home page"})

	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Tool != "show_image" || call.Token != "session-token" || arguments["path"] != "shots/home.png" || arguments["caption"] != "The home page" {
		t.Errorf("relayed %+v", call)
	}
	if text != "Loom shows home.png to the user." || isError {
		t.Errorf("answer = %q, %v", text, isError)
	}
}

func TestListsBabysitMergeRequestForClaudeCodeToLoadUpFrontSayingNotToPoll(t *testing.T) {
	tool := nestedSessionTool(t, "babysit_merge_request")
	meta, _ := tool["_meta"].(map[string]any)
	if loaded := meta["anthropic/alwaysLoad"]; loaded != true {
		t.Errorf("_meta anthropic/alwaysLoad = %v, want true", loaded)
	}
	if description := tool["description"].(string); !strings.Contains(description, "end your turn") {
		t.Errorf("description = %q", description)
	}
}

func TestABabysitMergeRequestCallIsRelayedForAnySession(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"Babysit is watching.","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}})

	text, isError := callText(t, c, "babysit_merge_request", map[string]any{})

	if call := <-calls; call.Tool != "babysit_merge_request" || call.Token != "session-token" {
		t.Errorf("relayed %+v", call)
	}
	if text != "Babysit is watching." || isError {
		t.Errorf("answer = %q, %v", text, isError)
	}
}

func TestARenderHTMLCallIsRelayedOnlyForAFile(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"chart.html is empty","isError":true}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}})

	if text, isError := callText(t, c, "render_html", map[string]any{"title": "Chart", "html": "<p>hi"}); isError {
		t.Errorf("html answer = %q", text)
	}
	text, isError := callText(t, c, "render_html", map[string]any{"title": "Chart", "path": "chart.html"})

	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Tool != "render_html" || call.Token != "session-token" || arguments["path"] != "chart.html" || arguments["title"] != "Chart" {
		t.Errorf("relayed %+v", call)
	}
	if text != "chart.html is empty" || !isError {
		t.Errorf("answer = %q, %v", text, isError)
	}
}

func TestAShowImageCallFailsWithNoBridgeToRelayItTo(t *testing.T) {
	c := startWith(t, mcp.Config{Version: "1.2.3"})

	text, isError := callText(t, c, "show_image", map[string]any{"path": "shots/home.png"})

	if !isError || !strings.Contains(text, "isn't connected") {
		t.Errorf("answer = %q, %v", text, isError)
	}
}

func listenAsTheBridge(t *testing.T, answer string) (string, chan leadcall.Call) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	calls := make(chan leadcall.Call, 4)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			var call leadcall.Call
			if err := json.NewDecoder(conn).Decode(&call); err == nil {
				calls <- call
				fmt.Fprintln(conn, answer)
			}
			conn.Close()
		}
	}()
	return listener.Addr().String(), calls
}

func callText(t *testing.T, c *client, name string, arguments map[string]any) (string, bool) {
	t.Helper()
	c.send(map[string]any{"id": 9, "method": "tools/call", "params": map[string]any{"name": name, "arguments": arguments}})
	result := c.receive()["result"].(map[string]any)
	return result["content"].([]any)[0].(map[string]any)["text"].(string), result["isError"] == true
}

func TestANestedSessionToolsCallIsRelayedToTheBridgeAndItsAnswerReturned(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"[]","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, NestedSessions: true})

	text, isError := callText(t, c, "list_sessions", map[string]any{})

	if text != "[]" || isError {
		t.Errorf("result = %q (isError %v), want []", text, isError)
	}
	if call := <-calls; call.Token != "session-token" || call.Tool != "list_sessions" {
		t.Errorf("relayed %+v", call)
	}
}

func TestANestedSessionToolsCallGivesTheBridgeTheWaitLoomAllowsIt(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"{}","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token", AnswerTimeout: 8 * time.Minute}, NestedSessions: true})

	callText(t, c, "start_session", map[string]any{"prompt": "Spec it", "title": "Spec"})

	if call := <-calls; call.TimeoutMs != 480000 {
		t.Errorf("relayed timeoutMs = %d, want 480000", call.TimeoutMs)
	}
}

func TestANestedSessionToolsCallKeepsTheErrorTheClientAnswered(t *testing.T) {
	address, _ := listenAsTheBridge(t, `{"text":"This Session is none of yours.","isError":true}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "stale"}, NestedSessions: true})

	if text, isError := callText(t, c, "list_sessions", map[string]any{}); text != "This Session is none of yours." || !isError {
		t.Errorf("result = %q (isError %v)", text, isError)
	}
}

func TestANestedSessionToolsCallFailsClearlyWhileTheBridgeIsUnreachable(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	c := startWith(t, mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, NestedSessions: true})

	text, isError := callText(t, c, "list_sessions", map[string]any{})

	if !isError || !strings.Contains(text, "isn't connected to this Environment's bridge") {
		t.Errorf("result = %q (isError %v)", text, isError)
	}
}

func TestANestedSessionToolIsUnknownWhileNestedSessionsAreOff(t *testing.T) {
	c := start(t)
	c.send(map[string]any{"id": 1, "method": "tools/call", "params": map[string]any{"name": "list_sessions", "arguments": map[string]any{}}})
	if reply := c.receive(); reply["error"] == nil {
		t.Errorf("reply = %v, want an unknown tool error", reply)
	}
}
