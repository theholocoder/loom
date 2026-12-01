package protocol_test

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

func serveListener() {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(3)
	}
	if os.Getenv("LOOM_PID_FILE") != "" {
		spawnTool()
	}
	if to := os.Getenv("LOOM_WORKER_PID_FILE"); to != "" {
		shareWithWorker(listener.(*net.TCPListener), to)
	}
	term := make(chan os.Signal, 1)
	signal.Notify(term, syscall.SIGTERM)
	fmt.Printf("ready %d %d\n", listener.Addr().(*net.TCPAddr).Port, os.Getpid())
	select {
	case <-term:
		if mark := os.Getenv("LOOM_MARK_FILE"); mark != "" {
			_ = os.WriteFile(mark, []byte("terminated"), 0o644)
		}
	case <-time.After(time.Minute):
	}
}

func shareWithWorker(listener *net.TCPListener, pidFile string) {
	socket, err := listener.File()
	if err != nil {
		os.Exit(3)
	}
	self, err := os.Executable()
	if err != nil {
		os.Exit(3)
	}
	worker := exec.Command(self)
	worker.Env = append(os.Environ(), helperEnv+"=tool")
	worker.ExtraFiles = []*os.File{socket}
	if err := worker.Start(); err != nil {
		os.Exit(3)
	}
	if err := os.WriteFile(pidFile, []byte(strconv.Itoa(worker.Process.Pid)), 0o644); err != nil {
		os.Exit(3)
	}
}
