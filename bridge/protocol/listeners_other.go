//go:build !linux && !windows

package protocol

import (
	"errors"
	"os/exec"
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
	byPid := map[int]*listener{}
	var order []int
	pid := 0
	for _, line := range strings.Split(string(out), "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(line[1:])
			if pid > 0 && byPid[pid] == nil {
				byPid[pid] = &listener{Pid: pid}
				order = append(order, pid)
			}
		case 'n':
			colon := strings.LastIndexByte(line, ':')
			port, err := strconv.Atoi(line[colon+1:])
			if pid > 0 && colon >= 0 && err == nil && !containsInt(byPid[pid].Ports, port) {
				byPid[pid].Ports = append(byPid[pid].Ports, port)
			}
		}
	}
	if len(order) == 0 {
		return nil, nil
	}
	pids := make([]string, len(order))
	for i, p := range order {
		pids[i] = strconv.Itoa(p)
	}
	cwds := workingDirectories(pids)
	details := processDetails(pids)
	var found []listener
	for _, p := range order {
		cwd, ok := cwds[p]
		if !ok {
			continue
		}
		l := *byPid[p]
		l.Cwd = cwd
		l.Command = details[p].command
		l.StartedAt = details[p].startedAt
		found = append(found, l)
	}
	return found, nil
}

func workingDirectories(pids []string) map[int]string {
	out, _ := exec.Command(lsof, "-a", "-p", strings.Join(pids, ","), "-d", "cwd", "-Fn").Output()
	cwds := map[int]string{}
	pid := 0
	for _, line := range strings.Split(string(out), "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(line[1:])
		case 'n':
			if pid > 0 {
				cwds[pid] = line[1:]
			}
		}
	}
	return cwds
}

type processDetail struct {
	command   string
	startedAt int64
}

func processDetails(pids []string) map[int]processDetail {
	out, _ := exec.Command(ps, "-o", "pid=,lstart=,command=", "-p", strings.Join(pids, ",")).Output()
	details := map[int]processDetail{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		pid, err := strconv.Atoi(fields[0])
		if err != nil {
			continue
		}
		detail := processDetail{command: strings.Join(fields[6:], " ")}
		if started, err := time.ParseInLocation(psStartLayout, strings.Join(fields[1:6], " "), time.Local); err == nil {
			detail.startedAt = started.UnixMilli()
		}
		details[pid] = detail
	}
	return details
}

func containsInt(list []int, value int) bool {
	for _, v := range list {
		if v == value {
			return true
		}
	}
	return false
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
