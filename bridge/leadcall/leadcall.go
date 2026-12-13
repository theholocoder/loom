package leadcall

import (
	"encoding/json"
	"fmt"
	"net"
	"time"
)

type Call struct {
	Token     string          `json:"token"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

type Answer struct {
	Text    string `json:"text"`
	IsError bool   `json:"isError"`
}

const AnswerTimeout = time.Minute

const CallTimeout = AnswerTimeout + 5*time.Second

const MaxCall = 1 << 20

const dialTimeout = 5 * time.Second

func Disconnected(tool string) Answer {
	return failed(fmt.Sprintf("Loom isn't connected to this Environment's bridge, so it can't answer %s now.", tool))
}

func Late(tool string) Answer {
	return failed(fmt.Sprintf("Loom didn't answer %s in time.", tool))
}

func failed(why string) Answer {
	return Answer{Text: why + " Try again in a moment; if it keeps failing, tell the user.", IsError: true}
}

func Ask(address string, call Call) Answer {
	conn, err := net.DialTimeout("tcp", address, dialTimeout)
	if err != nil {
		return Disconnected(call.Tool)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(CallTimeout))
	if err := json.NewEncoder(conn).Encode(call); err != nil {
		return Disconnected(call.Tool)
	}
	var answer Answer
	if err := json.NewDecoder(conn).Decode(&answer); err != nil {
		return Disconnected(call.Tool)
	}
	return answer
}
