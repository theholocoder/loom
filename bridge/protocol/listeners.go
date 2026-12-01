package protocol

import (
	"fmt"
	"sort"
	"time"
)

type listener struct {
	Pid       int    `json:"pid"`
	Ports     []int  `json:"ports"`
	Cwd       string `json:"cwd"`
	Command   string `json:"command"`
	StartedAt int64  `json:"startedAt,omitempty"`
}

type listenersResult struct {
	Listeners []listener `json:"listeners"`
}

type stopListenerParams struct {
	Pid int `json:"pid"`
}

const maxListenerCommand = 300

func (s *server) listListeners() (*listenersResult, *Error) {
	all, err := listening()
	if err != nil {
		return nil, err
	}
	own := s.channels.pids()
	kept := []listener{}
	for _, l := range all {
		if own[l.Pid] {
			continue
		}
		sort.Ints(l.Ports)
		if len(l.Command) > maxListenerCommand {
			l.Command = l.Command[:maxListenerCommand]
		}
		kept = append(kept, l)
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Pid < kept[j].Pid })
	return &listenersResult{Listeners: kept}, nil
}

func (s *server) stopListener(params stopListenerParams) (struct{}, *Error) {
	if params.Pid <= 0 {
		return struct{}{}, &Error{Code: "bad_params", Message: "listeners.stop needs a pid"}
	}
	if s.channels.pids()[params.Pid] {
		return struct{}{}, &Error{Code: "refused", Message: fmt.Sprintf("process %d is one the bridge runs for Loom", params.Pid)}
	}
	return struct{}{}, stopTree(params.Pid, s.channels.grace)
}

func stopTree(pid int, grace time.Duration) *Error {
	tree, err := processTree(pid)
	if err != nil {
		return err
	}
	for _, p := range tree {
		terminate(p)
	}
	if waitGone(tree, time.Now().Add(grace)) {
		return nil
	}
	for _, p := range tree {
		kill(p)
	}
	if !waitGone(tree, time.Now().Add(time.Second)) {
		return &Error{Code: "exec_failed", Message: fmt.Sprintf("process %d is still running", pid)}
	}
	return nil
}

func waitGone(pids []int, deadline time.Time) bool {
	for {
		left := false
		for _, p := range pids {
			if alive(p) {
				left = true
				break
			}
		}
		if !left {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func descendants(pid int, parents map[int]int) []int {
	children := map[int][]int{}
	for child, parent := range parents {
		children[parent] = append(children[parent], child)
	}
	tree := []int{pid}
	for next := 0; next < len(tree); next++ {
		tree = append(tree, children[tree[next]]...)
	}
	return tree
}
