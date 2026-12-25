//go:build !windows

package proc

import (
	"errors"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

func Isolate(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error { return Kill(cmd) }
}

func Kill(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return nil
	}
	return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
}

func Detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

type Group struct {
	cmd   *exec.Cmd
	pgid  int
	ask   []syscall.Signal
	grace time.Duration
	done  chan struct{}

	mu       sync.Mutex
	stopping bool
	deadline time.Time
}

func Start(cmd *exec.Cmd, grace time.Duration) (*Group, error) {
	return start(cmd, grace, syscall.SIGTERM)
}

// StartTerminal is Start for a terminal's shell: an interactive shell ignores
// SIGTERM, and ends on the SIGHUP a closing terminal sends.
func StartTerminal(cmd *exec.Cmd, grace time.Duration) (*Group, error) {
	return start(cmd, grace, syscall.SIGHUP, syscall.SIGTERM)
}

func start(cmd *exec.Cmd, grace time.Duration, ask ...syscall.Signal) (*Group, error) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setsid = true
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = waitDelay
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &Group{cmd: cmd, pgid: cmd.Process.Pid, ask: ask, grace: grace, done: make(chan struct{})}, nil
}

func (g *Group) Stop() {
	g.mu.Lock()
	if g.stopping {
		g.mu.Unlock()
		return
	}
	g.stopping = true
	g.deadline = time.Now().Add(g.grace)
	g.mu.Unlock()
	select {
	case <-g.done:
		return
	default:
	}
	for _, signal := range g.ask {
		_ = syscall.Kill(-g.pgid, signal)
	}
	go func() {
		select {
		case <-g.done:
		case <-time.After(g.grace):
			_ = syscall.Kill(-g.pgid, syscall.SIGKILL)
		}
	}()
}

func (g *Group) Wait() error {
	err := g.cmd.Wait()
	if g.alive() {
		g.Stop()
		g.mu.Lock()
		deadline := g.deadline
		g.mu.Unlock()
		g.until(deadline)
		_ = syscall.Kill(-g.pgid, syscall.SIGKILL)
		g.until(time.Now().Add(time.Second))
	}
	close(g.done)
	return err
}

func (g *Group) until(deadline time.Time) {
	for g.alive() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
}

func (g *Group) alive() bool {
	err := syscall.Kill(-g.pgid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
