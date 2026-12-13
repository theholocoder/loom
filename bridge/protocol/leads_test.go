package protocol_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/leadcall"
	"github.com/theholocoder/loom/bridge/protocol"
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
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "list_sessions", Arguments: json.RawMessage(`{"status":"working"}`)})

	event := p.nextEvent()
	if event["event"] != "lead.call" {
		t.Fatalf("event = %v, want lead.call", event)
	}
	params := event["params"].(map[string]any)
	if params["token"] != "lead-token" || params["tool"] != "list_sessions" || params["arguments"].(map[string]any)["status"] != "working" {
		t.Errorf("lead.call params = %v", params)
	}
	p.call(2, "lead.answer", map[string]any{"call": params["call"], "text": "[]", "isError": false})

	if answer := answerOf(t, answered); answer != (leadcall.Answer{Text: "[]"}) {
		t.Errorf("answer = %+v", answer)
	}
}

func TestAnswersACallMainLeavesUnansweredWithAnError(t *testing.T) {
	defer protocol.SetLeadAnswerTimeout(50 * time.Millisecond)()
	p := startBridge(t)
	answered := ask(leadAddress(t, p), leadcall.Call{Token: "lead-token", Tool: "list_sessions"})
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
