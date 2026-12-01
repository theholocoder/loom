package protocol_test

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

type startedListener struct {
	pid  int
	port int
	dir  string
}

func startListener(t *testing.T, env ...string) startedListener {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(self)
	cmd.Dir = dir
	cmd.Env = append(append(os.Environ(), helperEnv+"=listen"), env...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { _ = cmd.Wait() }()
	t.Cleanup(func() { killStray(cmd.Process.Pid) })
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil {
		t.Fatalf("the listener said nothing: %v", err)
	}
	var started startedListener
	if _, err := fmt.Sscanf(line, "ready %d %d", &started.port, &started.pid); err != nil {
		t.Fatalf("the listener said %q", line)
	}
	started.dir = dir
	return started
}

func listenerOf(p *peer, id int, pid int) map[string]any {
	p.t.Helper()
	list, ok := p.call(id, "listeners.list", nil)["listeners"].([]any)
	if !ok {
		p.t.Fatal("listeners.list answered no list")
	}
	for _, entry := range list {
		listener := entry.(map[string]any)
		if listener["pid"] == float64(pid) {
			return listener
		}
	}
	return nil
}

func TestAProcessListeningOnAPortIsListedWithItsFolder(t *testing.T) {
	p := helperBridge(t)
	started := startListener(t)

	listener := listenerOf(p, 1, started.pid)

	if listener == nil {
		t.Fatalf("pid %d is not listed", started.pid)
	}
	if ports, _ := listener["ports"].([]any); len(ports) != 1 || ports[0] != float64(started.port) {
		t.Errorf("ports = %v, want [%d]", listener["ports"], started.port)
	}
	if listener["cwd"] != started.dir {
		t.Errorf("cwd = %v, want %s", listener["cwd"], started.dir)
	}
	if command, _ := listener["command"].(string); !strings.Contains(command, filepath.Base(os.Args[0])) {
		t.Errorf("command = %q, want the helper's", command)
	}
	if startedAt, _ := listener["startedAt"].(float64); time.Since(time.UnixMilli(int64(startedAt))).Abs() > time.Minute {
		t.Errorf("startedAt = %v, want about now", listener["startedAt"])
	}
}

func TestAChannelsOwnProcessIsNotListed(t *testing.T) {
	p := helperBridge(t)
	channel := p.open(1, "listen", nil)
	event := p.nextEvent()
	var port, pid int
	if _, err := fmt.Sscanf(string(decode(t, event["params"].(map[string]any)["data"])), "ready %d %d", &port, &pid); err != nil {
		t.Fatalf("the listener said %v", event)
	}

	if listener := listenerOf(p, 2, pid); listener != nil {
		t.Errorf("the channel's process is listed: %v", listener)
	}
	p.call(3, "channel.kill", map[string]any{"channel": channel})
}

func TestStoppingAListenerEndsItAndWhatItStarted(t *testing.T) {
	p := helperBridge(t)
	dir := t.TempDir()
	mark := filepath.Join(dir, "terminated")
	pidFile := filepath.Join(dir, "tool.pid")
	started := startListener(t, "LOOM_MARK_FILE="+mark, "LOOM_PID_FILE="+pidFile)
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	tool, _ := strconv.Atoi(string(raw))
	t.Cleanup(func() { killStray(tool) })

	p.call(1, "listeners.stop", map[string]any{"pid": started.pid})

	if running(started.pid) {
		t.Errorf("the listener is still running")
	}
	if running(tool) {
		t.Errorf("what the listener started is still running")
	}
	if _, err := os.Stat(mark); err != nil {
		t.Errorf("the listener never saw SIGTERM: %v", err)
	}
}

func TestStoppingAChannelsOwnProcessIsRefused(t *testing.T) {
	p := helperBridge(t)
	channel := p.open(1, "listen", nil)
	event := p.nextEvent()
	var port, pid int
	if _, err := fmt.Sscanf(string(decode(t, event["params"].(map[string]any)["data"])), "ready %d %d", &port, &pid); err != nil {
		t.Fatalf("the listener said %v", event)
	}

	p.send(map[string]any{"id": 2, "method": "listeners.stop", "params": map[string]any{"pid": pid}})
	reply := p.response(2)

	if failure, _ := reply["error"].(map[string]any); failure["code"] != "refused" {
		t.Errorf("reply = %v, want a refused error", reply)
	}
	if !running(pid) {
		t.Errorf("the channel's process was stopped")
	}
	p.call(3, "channel.kill", map[string]any{"channel": channel})
}

func TestAWorkerSharingItsParentsSocketIsNotListedApart(t *testing.T) {
	p := helperBridge(t)
	pidFile := filepath.Join(t.TempDir(), "worker.pid")
	started := startListener(t, "LOOM_WORKER_PID_FILE="+pidFile)
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	worker, _ := strconv.Atoi(string(raw))
	t.Cleanup(func() { killStray(worker) })

	if listenerOf(p, 1, started.pid) == nil {
		t.Errorf("the listener %d is not listed", started.pid)
	}
	if listener := listenerOf(p, 2, worker); listener != nil {
		t.Errorf("its worker is listed apart: %v", listener)
	}
}
