package protocol

import (
	"errors"
	"fmt"
	"sort"

	"github.com/theholocoder/loom/bridge/proc"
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
	if err := proc.StopTree(params.Pid, s.channels.grace); errors.Is(err, proc.ErrUnsupported) {
		return struct{}{}, &Error{Code: "unsupported", Message: err.Error()}
	} else if err != nil {
		return struct{}{}, &Error{Code: "exec_failed", Message: err.Error()}
	}
	return struct{}{}, nil
}
