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
	TimeoutMs int64           `json:"timeoutMs,omitempty"`
}

func (c Call) AnswerTimeout() time.Duration {
	if c.TimeoutMs > 0 {
		return time.Duration(c.TimeoutMs) * time.Millisecond
	}
	return DefaultAnswerTimeout
}

func (c Call) ConnectionTimeout() time.Duration {
	return c.AnswerTimeout() + connectionMargin
}

type Answer struct {
	Text    string `json:"text"`
	IsError bool   `json:"isError"`
	Image   *Image `json:"image,omitempty"`
}

type Image struct {
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

const DefaultAnswerTimeout = time.Minute

const connectionMargin = 5 * time.Second

const MaxCall = 1 << 20

const ReadTimeout = 5 * time.Second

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
	_ = conn.SetDeadline(time.Now().Add(call.ConnectionTimeout()))
	if err := json.NewEncoder(conn).Encode(call); err != nil {
		return Disconnected(call.Tool)
	}
	var answer Answer
	if err := json.NewDecoder(conn).Decode(&answer); err != nil {
		return Disconnected(call.Tool)
	}
	return answer
}
