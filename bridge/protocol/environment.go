package protocol

import (
	"context"
	"sync"

	"github.com/theholocoder/loom/bridge/report"
	"github.com/theholocoder/loom/bridge/shellenv"
)

type environmentResult struct {
	Source string `json:"source"`
}

type environment struct {
	ctx     context.Context
	machine Machine
	ready   chan struct{}
	mu      sync.Mutex
	env     shellenv.Env
}

func newEnvironment(ctx context.Context, machine Machine) *environment {
	if machine.ShellTimeout == 0 {
		machine.ShellTimeout = shellenv.DefaultTimeout
	}
	e := &environment{ctx: ctx, machine: machine, ready: make(chan struct{})}
	go func() {
		defer report.Recover()
		e.set(e.resolve())
		close(e.ready)
	}()
	return e
}

func (e *environment) get() shellenv.Env {
	<-e.ready
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.env
}

func (e *environment) reload() shellenv.Env {
	env := e.resolve()
	<-e.ready
	e.set(env)
	return env
}

func (e *environment) resolve() shellenv.Env {
	return shellenv.Resolve(e.ctx, e.machine.Shell, e.machine.Environ, e.machine.ShellTimeout)
}

func (e *environment) set(env shellenv.Env) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.env = env
}
