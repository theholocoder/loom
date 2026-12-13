package leadcall_test

import (
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/leadcall"
)

func TestACallWaitsAsLongAsItNamesOrElseTheDefault(t *testing.T) {
	if got := (leadcall.Call{TimeoutMs: 480000}).AnswerTimeout(); got != 8*time.Minute {
		t.Errorf("named = %v, want 8m", got)
	}
	if got := (leadcall.Call{}).AnswerTimeout(); got != leadcall.DefaultAnswerTimeout {
		t.Errorf("unnamed = %v, want %v", got, leadcall.DefaultAnswerTimeout)
	}
}

func TestACallsConnectionOutlastsItsWaitForAnAnswer(t *testing.T) {
	for _, call := range []leadcall.Call{{TimeoutMs: 480000}, {}} {
		if call.ConnectionTimeout() <= call.AnswerTimeout() {
			t.Errorf("%+v: connection %v doesn't outlast the answer's %v", call, call.ConnectionTimeout(), call.AnswerTimeout())
		}
	}
}
