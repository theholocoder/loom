package protocol

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"sync"
	"time"

	"github.com/theholocoder/loom/bridge/leadcall"
	"github.com/theholocoder/loom/bridge/report"
)

var leadAnswerTimeout = leadcall.AnswerTimeout

type leadCallEvent struct {
	Call      int             `json:"call"`
	Token     string          `json:"token"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

type leadAnswerParams struct {
	Call int `json:"call"`
	leadcall.Answer
}

type leadCalls struct {
	ctx      context.Context
	out      *writer
	listener net.Listener

	mu      sync.Mutex
	nextID  int
	pending map[int]chan leadcall.Answer
}

func newLeadCalls(ctx context.Context, out *writer) *leadCalls {
	l := &leadCalls{ctx: ctx, out: out, pending: map[int]chan leadcall.Answer{}}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		report.Capture(fmt.Errorf("listening for Lead tool calls: %w", err))
		return l
	}
	l.listener = listener
	go func() {
		<-ctx.Done()
		listener.Close()
	}()
	go l.accept()
	return l
}

func (l *leadCalls) address() string {
	if l.listener == nil {
		return ""
	}
	return l.listener.Addr().String()
}

func (l *leadCalls) accept() {
	for {
		conn, err := l.listener.Accept()
		if err != nil {
			return
		}
		go l.serve(conn)
	}
}

func (l *leadCalls) serve(conn net.Conn) {
	defer conn.Close()
	defer report.Recover()
	_ = conn.SetDeadline(time.Now().Add(leadAnswerTimeout + 5*time.Second))
	var call leadcall.Call
	if err := json.NewDecoder(io.LimitReader(conn, leadcall.MaxCall)).Decode(&call); err != nil {
		return
	}
	_ = json.NewEncoder(conn).Encode(l.relay(call))
}

func (l *leadCalls) relay(call leadcall.Call) leadcall.Answer {
	id, answered := l.open()
	defer l.forget(id)
	if err := l.out.write(event{Event: "lead.call", Params: leadCallEvent{Call: id, Token: call.Token, Tool: call.Tool, Arguments: call.Arguments}}); err != nil {
		return leadcall.Disconnected(call.Tool)
	}
	timeout := time.NewTimer(leadAnswerTimeout)
	defer timeout.Stop()
	select {
	case answer := <-answered:
		return answer
	case <-timeout.C:
		return leadcall.Answer{Text: fmt.Sprintf("Loom didn't answer %s in time. Try again in a moment; if it keeps failing, tell the user.", call.Tool), IsError: true}
	case <-l.ctx.Done():
		return leadcall.Disconnected(call.Tool)
	}
}

func (l *leadCalls) open() (int, chan leadcall.Answer) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.nextID++
	answered := make(chan leadcall.Answer, 1)
	l.pending[l.nextID] = answered
	return l.nextID, answered
}

func (l *leadCalls) forget(id int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.pending, id)
}

func (l *leadCalls) answer(params leadAnswerParams) (any, *Error) {
	l.mu.Lock()
	answered, ok := l.pending[params.Call]
	delete(l.pending, params.Call)
	l.mu.Unlock()
	if !ok {
		return nil, &Error{Code: "not_found", Message: fmt.Sprintf("no Lead tool call %d is waiting for an answer", params.Call)}
	}
	answered <- params.Answer
	return struct{}{}, nil
}
