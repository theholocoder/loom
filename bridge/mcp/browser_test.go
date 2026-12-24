package mcp_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/theholocoder/loom/bridge/mcp"
)

const toolsOfAnySession = "link_merge_request link_issue render_html show_image babysit_merge_request"

func browserSession(address string) mcp.Config {
	return mcp.Config{Version: "1.2.3", Loom: mcp.Loom{Address: address, Token: "session-token"}, Browser: true}
}

func TestListsTheBrowserToolsOnlyWhenTheEnvTurnsThemOn(t *testing.T) {
	session := mcp.Loom{Address: "127.0.0.1:1", Token: "session-token"}
	for _, tc := range []struct {
		config mcp.Config
		want   string
	}{
		{mcp.Config{Loom: session}, "[" + toolsOfAnySession + "]"},
		{mcp.Config{Browser: true}, "[" + toolsOfAnySession + "]"},
		{mcp.Config{Loom: session, Browser: true}, "[" + toolsOfAnySession + " browser_status browser_open browser_snapshot browser_act browser_wait_for browser_evaluate browser_resize browser_dialog]"},
	} {
		c := startWith(t, tc.config)
		if names := fmt.Sprint(toolNames(c)); names != tc.want {
			t.Errorf("%+v: tools = %v, want %v", tc.config, names, tc.want)
		}
	}
}

func TestABrowserToolIsUnknownWhileTheBrowserIsOff(t *testing.T) {
	config := browserSession("127.0.0.1:1")
	config.Browser = false
	c := startWith(t, config)
	c.send(map[string]any{"id": "1", "method": "tools/call", "params": map[string]any{"name": "browser_snapshot", "arguments": map[string]any{}}})

	if failure, _ := c.receive()["error"].(map[string]any); failure["code"] != float64(-32602) {
		t.Errorf("error = %v, want an unknown tool", failure)
	}
}

func TestABrowserCallIsRelayedAndItsAnswerCarriesTheImage(t *testing.T) {
	address, calls := listenAsTheBridge(t, `{"text":"button Add","isError":false,"image":{"mimeType":"image/png","data":"aW1hZ2U="}}`)
	c := startWith(t, browserSession(address))
	c.send(map[string]any{"id": "1", "method": "tools/call", "params": map[string]any{"name": "browser_snapshot", "arguments": map[string]any{"image": true}}})

	content := c.receive()["result"].(map[string]any)["content"].([]any)
	if len(content) != 2 {
		t.Fatalf("content = %v, want the text and the image", content)
	}
	if text := content[0].(map[string]any); text["type"] != "text" || text["text"] != "button Add" {
		t.Errorf("text = %v", text)
	}
	if image := content[1].(map[string]any); image["type"] != "image" || image["mimeType"] != "image/png" || image["data"] != "aW1hZ2U=" {
		t.Errorf("image = %v", image)
	}
	call := <-calls
	var arguments map[string]any
	if err := json.Unmarshal(call.Arguments, &arguments); err != nil || call.Token != "session-token" || call.Tool != "browser_snapshot" || arguments["image"] != true {
		t.Errorf("relayed %+v", call)
	}
}

func TestConfigFromEnvTakesWhetherTheBrowserIsOn(t *testing.T) {
	for value, want := range map[string]bool{"1": true, "": false, "0": false} {
		env := map[string]string{"LOOM_BROWSER": value}
		if got := mcp.ConfigFromEnv("1.2.3", func(name string) string { return env[name] }).Browser; got != want {
			t.Errorf("LOOM_BROWSER=%q: browser = %v, want %v", value, got, want)
		}
	}
}
