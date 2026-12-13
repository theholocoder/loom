package mcp_test

import (
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"testing"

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

func TestListsTheLeadToolsOnlyWhenTheEnvNamesALead(t *testing.T) {
	for _, tc := range []struct {
		lead mcp.Lead
		want string
	}{
		{mcp.Lead{}, "[link_merge_request link_issue render_html]"},
		{mcp.Lead{Address: "127.0.0.1:1"}, "[link_merge_request link_issue render_html]"},
		{mcp.Lead{Token: "lead-token"}, "[link_merge_request link_issue render_html]"},
		{mcp.Lead{Address: "127.0.0.1:1", Token: "lead-token"}, "[link_merge_request link_issue render_html list_sessions]"},
	} {
		c := startWith(t, mcp.Config{Version: "1.2.3", Lead: tc.lead})
		if names := fmt.Sprint(toolNames(c)); names != tc.want {
			t.Errorf("%+v: tools = %v, want %v", tc.lead, names, tc.want)
		}
	}
}

func TestConfigFromEnvTakesTheBridgesAddressAndTheLeadsToken(t *testing.T) {
	env := map[string]string{"LOOM_BRIDGE_ADDRESS": "127.0.0.1:4000", "LOOM_LEAD_TOKEN": "lead-token"}
	config := mcp.ConfigFromEnv("1.2.3", func(name string) string { return env[name] })

	if config.Lead != (mcp.Lead{Address: "127.0.0.1:4000", Token: "lead-token"}) {
		t.Errorf("lead = %+v", config.Lead)
	}
}

type relayed struct {
	Token     string         `json:"token"`
	Tool      string         `json:"tool"`
	Arguments map[string]any `json:"arguments"`
}

func listenAsTheBridge(t *testing.T, answer string) (string, chan relayed) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	calls := make(chan relayed, 4)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			var call relayed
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

func TestALeadToolsCallIsRelayedToTheBridgeAndItsAnswerReturned(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"[]","isError":false}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Lead: mcp.Lead{Address: address, Token: "lead-token"}})

	text, isError := callText(t, c, "list_sessions", map[string]any{})

	if text != "[]" || isError {
		t.Errorf("result = %q (isError %v), want []", text, isError)
	}
	if call := <-calls; call.Token != "lead-token" || call.Tool != "list_sessions" {
		t.Errorf("relayed %+v", call)
	}
}

func TestALeadToolsCallKeepsTheErrorTheClientAnswered(t *testing.T) {
	address, _ := listenAsTheBridge(t, `{"text":"This is no Lead's.","isError":true}`)
	c := startWith(t, mcp.Config{Version: "1.2.3", Lead: mcp.Lead{Address: address, Token: "stale"}})

	if text, isError := callText(t, c, "list_sessions", map[string]any{}); text != "This is no Lead's." || !isError {
		t.Errorf("result = %q (isError %v)", text, isError)
	}
}

func TestALeadToolsCallFailsClearlyWhileTheBridgeIsUnreachable(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	c := startWith(t, mcp.Config{Version: "1.2.3", Lead: mcp.Lead{Address: address, Token: "lead-token"}})

	text, isError := callText(t, c, "list_sessions", map[string]any{})

	if !isError || !strings.Contains(text, "isn't connected to this Environment's bridge") {
		t.Errorf("result = %q (isError %v)", text, isError)
	}
}

func TestALeadToolIsUnknownWithoutALead(t *testing.T) {
	c := start(t)
	c.send(map[string]any{"id": 1, "method": "tools/call", "params": map[string]any{"name": "list_sessions", "arguments": map[string]any{}}})
	if reply := c.receive(); reply["error"] == nil {
		t.Errorf("reply = %v, want an unknown tool error", reply)
	}
}
