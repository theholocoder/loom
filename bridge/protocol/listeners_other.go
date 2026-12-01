//go:build !linux && !windows

package protocol

import (
	"errors"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const lsof = "/usr/sbin/lsof"

const ps = "/bin/ps"

const psStartLayout = "Mon Jan _2 15:04:05 2006"

func listening() ([]listener, *Error) {
	out, err := exec.Command(lsof, "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn").Output()
	if err != nil && len(out) == 0 {
		return nil, nil
	}
	names, order := lsofNames(out)
	ports := map[int][]int{}
	for _, pid := range order {
		for _, name := range names[pid] {
			colon := strings.LastIndexByte(name, ':')
			port, err := strconv.Atoi(name[colon+1:])
			if colon >= 0 && err == nil && !slices.Contains(ports[pid], port) {
				ports[pid] = append(ports[pid], port)
			}
		}
	}
	if len(order) == 0 {
		return nil, nil
	}
	pids := make([]string, len(order))
	for i, pid := range order {
		pids[i] = strconv.Itoa(pid)
	}
	cwds, _ := lsofNames(lsofOutput("-a", "-p", strings.Join(pids, ","), "-d", "cwd", "-Fn"))
	details := processDetails(pids)
	var found []listener
	for _, pid := range order {
		if parent := details[pid].parent; sharesAPort(ports[pid], ports[parent]) {
			continue
		}
		cwd := cwds[pid]
		if len(cwd) == 0 {
			continue
		}
		found = append(found, listener{Pid: pid, Ports: ports[pid], Cwd: cwd[0], Command: details[pid].command, StartedAt: details[pid].startedAt})
	}
	return found, nil
}

func lsofOutput(args ...string) []byte {
	out, _ := exec.Command(lsof, args...).Output()
	return out
}

func lsofNames(out []byte) (map[int][]string, []int) {
	names := map[int][]string{}
	var order []int
	pid := 0
	for _, line := range strings.Split(string(out), "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(line[1:])
			if _, known := names[pid]; pid > 0 && !known {
				names[pid] = nil
				order = append(order, pid)
			}
		case 'n':
			if pid > 0 {
				names[pid] = append(names[pid], line[1:])
			}
		}
	}
	return names, order
}

func sharesAPort(ports, parentPorts []int) bool {
	for _, port := range ports {
		if slices.Contains(parentPorts, port) {
			return true
		}
	}
	return false
}

type processDetail struct {
	parent    int
	command   string
	startedAt int64
}

func processDetails(pids []string) map[int]processDetail {
	out, _ := exec.Command(ps, "-o", "pid=,ppid=,lstart=,command=", "-p", strings.Join(pids, ",")).Output()
	details := map[int]processDetail{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 8 {
			continue
		}
		pid, err := strconv.Atoi(fields[0])
		if err != nil {
			continue
		}
		parent, _ := strconv.Atoi(fields[1])
		detail := processDetail{parent: parent, command: strings.Join(fields[7:], " ")}
		if started, err := time.ParseInLocation(psStartLayout, strings.Join(fields[2:7], " "), time.Local); err == nil {
			detail.startedAt = started.UnixMilli()
		}
		details[pid] = detail
	}
	return details
}

func processTree(pid int) ([]int, *Error) {
	out, err := exec.Command(ps, "-A", "-o", "pid=,ppid=").Output()
	if err != nil {
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	parents := map[int]int{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		child, errChild := strconv.Atoi(fields[0])
		parent, errParent := strconv.Atoi(fields[1])
		if errChild == nil && errParent == nil {
			parents[child] = parent
		}
	}
	return descendants(pid, parents), nil
}

func alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}
