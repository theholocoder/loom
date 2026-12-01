package protocol

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const clockTicksPerSecond = 100

const tcpListenState = "0A"

func listening() ([]listener, *Error) {
	ports := map[string]int{}
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		readListeningSockets(table, ports)
	}
	if len(ports) == 0 {
		return nil, nil
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	boot := bootTime()
	var found []listener
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		listening := socketPorts(pid, ports)
		if len(listening) == 0 {
			continue
		}
		cwd, err := os.Readlink(filepath.Join("/proc", entry.Name(), "cwd"))
		if err != nil {
			continue
		}
		found = append(found, listener{Pid: pid, Ports: listening, Cwd: cwd, Command: commandLine(pid), StartedAt: startedAt(pid, boot)})
	}
	return found, nil
}

func readListeningSockets(table string, ports map[string]int) {
	file, err := os.Open(table)
	if err != nil {
		return
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Scan()
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 || fields[3] != tcpListenState {
			continue
		}
		address := fields[1]
		colon := strings.LastIndexByte(address, ':')
		port, err := strconv.ParseInt(address[colon+1:], 16, 32)
		if colon < 0 || err != nil {
			continue
		}
		ports[fields[9]] = int(port)
	}
}

func socketPorts(pid int, ports map[string]int) []int {
	dir := filepath.Join("/proc", strconv.Itoa(pid), "fd")
	fds, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	seen := map[int]bool{}
	var listening []int
	for _, fd := range fds {
		target, err := os.Readlink(filepath.Join(dir, fd.Name()))
		if err != nil || !strings.HasPrefix(target, "socket:[") {
			continue
		}
		port, ok := ports[strings.TrimSuffix(strings.TrimPrefix(target, "socket:["), "]")]
		if ok && !seen[port] {
			seen[port] = true
			listening = append(listening, port)
		}
	}
	return listening
}

func commandLine(pid int) string {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(strings.ReplaceAll(string(raw), "\x00", " "))
}

func statFields(pid int) []string {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return nil
	}
	text := string(raw)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return nil
	}
	return strings.Fields(text[end+1:])
}

func bootTime() int64 {
	raw, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if seconds, ok := strings.CutPrefix(line, "btime "); ok {
			boot, _ := strconv.ParseInt(strings.TrimSpace(seconds), 10, 64)
			return boot
		}
	}
	return 0
}

func startedAt(pid int, boot int64) int64 {
	fields := statFields(pid)
	if boot == 0 || len(fields) < 20 {
		return 0
	}
	ticks, err := strconv.ParseInt(fields[19], 10, 64)
	if err != nil {
		return 0
	}
	return boot*1000 + ticks*1000/clockTicksPerSecond
}

func processTree(pid int) ([]int, *Error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	parents := map[int]int{}
	for _, entry := range entries {
		child, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		if fields := statFields(child); len(fields) > 1 {
			if parent, err := strconv.Atoi(fields[1]); err == nil {
				parents[child] = parent
			}
		}
	}
	return descendants(pid, parents), nil
}

func alive(pid int) bool {
	fields := statFields(pid)
	return len(fields) > 0 && fields[0] != "Z" && fields[0] != "X"
}
