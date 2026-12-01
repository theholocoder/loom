package protocol_test

import (
	"fmt"
	"net"
	"os"
	"os/signal"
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
