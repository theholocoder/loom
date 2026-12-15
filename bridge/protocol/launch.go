package protocol

import (
	"fmt"
	"os/exec"

	"github.com/theholocoder/loom/bridge/proc"
	"github.com/theholocoder/loom/bridge/shellenv"
)

type launchParams struct {
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Cwd     string            `json:"cwd"`
	Env     map[string]string `json:"env"`
}

type launchResult struct {
	Path string `json:"path"`
}

func launch(env shellenv.Env, params launchParams) (*launchResult, *Error) {
	if params.Command == "" {
		return nil, &Error{Code: "bad_params", Message: "launch needs a command"}
	}
	path, err := env.LookPathFull(params.Command)
	if err != nil {
		return nil, &Error{Code: "not_found", Message: fmt.Sprintf("%s is not on the PATH", params.Command)}
	}
	cmd := exec.Command(path, params.Args...)
	cmd.Dir = params.Cwd
	cmd.Env = env.Full()
	// exec.Cmd keeps the last of duplicate variables, so these win.
	for name, value := range params.Env {
		cmd.Env = append(cmd.Env, name+"="+value)
	}
	proc.Detach(cmd)
	if err := cmd.Start(); err != nil {
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	go func() { _ = cmd.Wait() }()
	return &launchResult{Path: path}, nil
}
