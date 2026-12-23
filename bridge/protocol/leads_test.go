package protocol_test

import (
	"bufio"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/leadcall"
)

func leadAddress(t *testing.T, p *peer) string {
	t.Helper()
	address, _ := p.call(1, "handshake", nil)["address"].(string)
	if !strings.HasPrefix(address, "127.0.0.1:") {
		t.Fatalf("handshake address = %q, want a loopback one", address)
	}
	return address
}

func ask(address string, call leadcall.Call) chan leadcall.Answer {
	answered := make(chan leadcall.Answer, 1)
	go func() { answered <- leadcall.Ask(address, call) }()
	return answered
}

func answerOf(t *testing.T, answered chan leadcall.Answer) leadcall.Answer {
	t.Helper()
	select {
	case answer := <-answered:
		return answer
	case <-time.After(5 * time.Second):
		t.Fatal("the call was not answered")
		return leadcall.Answer{}
	}
}

func TestRelaysALeadsToolCallToMainAndMainsAnswerBack(t *testing.T) {
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "list_sessions", Arguments: json.RawMessage(`{"passed":"on"}`)})

	event := p.nextEvent()
	if event["event"] != "lead.call" {
		t.Fatalf("event = %v, want lead.call", event)
	}
	params := event["params"].(map[string]any)
	if params["token"] != "lead-token" || params["tool"] != "list_sessions" || params["arguments"].(map[string]any)["passed"] != "on" {
		t.Errorf("lead.call params = %v", params)
	}
	p.call(2, "lead.answer", map[string]any{"call": params["call"], "text": "[]", "isError": false})

	if answer := answerOf(t, answered); answer != (leadcall.Answer{Text: "[]"}) {
		t.Errorf("answer = %+v", answer)
	}
}

func TestRelaysTheImageOfAnAnswer(t *testing.T) {
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "session-token", Tool: "browser_snapshot"})
	call := p.nextEvent()["params"].(map[string]any)["call"]
	data := strings.Repeat("aW1h", 1<<20)
	p.call(2, "lead.answer", map[string]any{"call": call, "text": "the page", "isError": false, "image": map[string]any{"mimeType": "image/png", "data": data}})

	answer := answerOf(t, answered)

	if answer.Image == nil || answer.Image.MimeType != "image/png" || answer.Image.Data != data {
		t.Errorf("the answer's image didn't come through whole")
	}
}

func TestWaitsForMainsAnswerAsLongAsTheCallAllows(t *testing.T) {
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "start_session", TimeoutMs: 2000})
	call := p.nextEvent()["params"].(map[string]any)["call"]
	time.Sleep(300 * time.Millisecond)
	p.call(2, "lead.answer", map[string]any{"call": call, "text": "{}", "isError": false})

	if answer := answerOf(t, answered); answer != (leadcall.Answer{Text: "{}"}) {
		t.Errorf("answer = %+v", answer)
	}
}

func TestAnswersACallMainLeavesUnansweredPastItsTimeoutWithAnError(t *testing.T) {
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "list_sessions", TimeoutMs: 50})
	call := p.nextEvent()["params"].(map[string]any)["call"]

	answer := answerOf(t, answered)

	if !answer.IsError || !strings.Contains(answer.Text, "list_sessions") {
		t.Errorf("answer = %+v, want an error naming the tool", answer)
	}
	p.send(map[string]any{"id": 2, "method": "lead.answer", "params": map[string]any{"call": call, "text": "[]"}})
	if reply := p.response(2); reply["error"].(map[string]any)["code"] != "not_found" {
		t.Errorf("a late answer: %v, want not_found", reply)
	}
}

func TestAnswersACallPendingAsTheBridgeShutsDownWithAnError(t *testing.T) {
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "list_sessions"})
	p.nextEvent()

	p.stdin.Close()

	if answer := answerOf(t, answered); answer != leadcall.Disconnected("list_sessions") {
		t.Errorf("answer = %+v", answer)
	}
}

func TestLeavesTheCallerToHangUpOnceItHasItsAnswer(t *testing.T) {
	p := startBridge(t)
	conn, err := net.Dial("tcp", leadAddress(t, p))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := json.NewEncoder(conn).Encode(leadcall.Call{Token: "lead-token", Tool: "read_session"}); err != nil {
		t.Fatal(err)
	}
	call := p.nextEvent()["params"].(map[string]any)["call"]
	p.call(2, "lead.answer", map[string]any{"call": call, "text": "{}", "isError": false})
	reader := bufio.NewReader(conn)
	if line, err := reader.ReadString('\n'); err != nil || !strings.Contains(line, `"text":"{}"`) {
		t.Fatalf("answer = %q, %v", line, err)
	}

	_ = conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	_, err = reader.ReadByte()

	if timeout, ok := err.(net.Error); !ok || !timeout.Timeout() {
		t.Errorf("after its answer the bridge hung up first (%v): its side of the connection then lingers in TIME_WAIT on the Lead tools' port, where Windows refuses a later call that reuses the client port", err)
	}
}
