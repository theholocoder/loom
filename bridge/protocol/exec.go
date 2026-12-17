package protocol

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"time"
	"unicode/utf8"

	"github.com/theholocoder/loom/bridge/proc"
	"github.com/theholocoder/loom/bridge/shellenv"
)

const defaultExecTimeout = 30 * time.Second

const (
	maxStdout = 6 << 20
	// maxEncodedStdout and maxEncodedStderr bound what each takes in the
	// answer's JSON, together within MaxFrameSize.
	maxEncodedStdout = 13 << 20
	maxEncodedStderr = 2 << 20
	maxOutput        = 1 << 20
)

type execParams struct {
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	TimeoutMs int      `json:"timeoutMs"`
	// Cwd is the directory to run in; empty means the bridge's own. An older
	// bridge ignores the field and runs in its own directory.
	Cwd string `json:"cwd,omitempty"`
}

type execResult struct {
	Path            string `json:"path"`
	ExitCode        int    `json:"exitCode"`
	Stdout          string `json:"stdout"`
	Stderr          string `json:"stderr"`
	StdoutTruncated bool   `json:"stdoutTruncated,omitempty"`
}

// runCommand runs a command to completion in env, with no stdin, in the C
// locale: what it prints is for Loom to parse, and its messages are then in
// English whatever the user's language. A command not on the PATH is a not_found error, one whose folder doesn't exist a
// no_directory error; one that outlives its timeout is
// killed, with its process group, and is a timeout error.
func runCommand(ctx context.Context, env shellenv.Env, params execParams) (*execResult, *Error) {
	if params.Command == "" {
		return nil, &Error{Code: "bad_params", Message: "exec needs a command"}
	}
	path, err := env.LookPath(params.Command)
	if err != nil {
		return nil, &Error{Code: "not_found", Message: fmt.Sprintf("%s is not on the PATH", params.Command)}
	}
	timeout := defaultExecTimeout
	if params.TimeoutMs > 0 {
		timeout = time.Duration(params.TimeoutMs) * time.Millisecond
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := toolCommand(ctx, env, path, params.Args...)
	cmd.Dir = params.Cwd
	stdout, stderr := &cappedBuffer{limit: maxStdout}, &cappedBuffer{limit: maxOutput}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	err = cmd.Run()
	if stopped := interrupted(ctx, params.Command, timeout); stopped != nil {
		return nil, stopped
	}
	if !exited(err) {
		if missingDirectory(params.Cwd) {
			return nil, &Error{Code: "no_directory", Message: fmt.Sprintf("the folder %s doesn't exist", params.Cwd)}
		}
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	out, whole := fitEncoded(stdout.String(), maxEncodedStdout)
	errOut, _ := fitEncoded(stderr.String(), maxEncodedStderr)
	return &execResult{Path: path, ExitCode: cmd.ProcessState.ExitCode(), Stdout: out, Stderr: errOut, StdoutTruncated: stdout.truncated || !whole}, nil
}

// toolCommand prepares path to run in env, in the C locale: what it prints is
// for Loom to parse, and its messages are then in English whatever the user's
// language. Ending ctx kills it with its process group.
func toolCommand(ctx context.Context, env shellenv.Env, path string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, path, args...)
	// The last LC_ALL wins; it overrides LANG and LC_*, and gettext then
	// ignores LANGUAGE.
	cmd.Env = append(env.ForTools(), "LC_ALL=C")
	proc.Isolate(cmd)
	cmd.WaitDelay = time.Second
	return cmd
}

func interrupted(ctx context.Context, what string, timeout time.Duration) *Error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &Error{Code: "timeout", Message: fmt.Sprintf("%s did not finish within %v", what, timeout)}
	}
	if ctx.Err() != nil {
		return &Error{Code: "cancelled", Message: "the bridge is shutting down"}
	}
	return nil
}

// exited tells whether a command's Run error still means it ran and exited,
// with any code.
func exited(err error) bool {
	var exit *exec.ExitError
	// ErrWaitDelay: the command exited, but something it started kept its
	// output open; what it printed before exiting still counts.
	return err == nil || errors.As(err, &exit) || errors.Is(err, exec.ErrWaitDelay)
}

// With SysProcAttr set, as proc.Isolate does, Go skips its own check of the
// working directory and reports a missing one as if the program were missing.
func missingDirectory(dir string) bool {
	if dir == "" {
		return false
	}
	_, err := os.Stat(dir)
	return errors.Is(err, fs.ErrNotExist)
}

func fitEncoded(text string, limit int) (string, bool) {
	size := 0
	for i := 0; i < len(text); {
		r, width := utf8.DecodeRuneInString(text[i:])
		size += encodedSize(r, width)
		if size > limit {
			return text[:i], false
		}
		i += width
	}
	return text, true
}

func encodedSize(r rune, width int) int {
	switch {
	case r == '"' || r == '\\' || r == '\n' || r == '\r' || r == '\t':
		return len(`\n`)
	case r < ' ' || r == '\u2028' || r == '\u2029' || r == utf8.RuneError && width == 1:
		return len(`\u0000`)
	default:
		return width
	}
}

// cappedBuffer keeps the first limit bytes written to it and drops the rest,
// so a chatty command can't exhaust the bridge's memory. The buffer isn't
// embedded: io.Copy would fill it through its ReadFrom, past the limit.
type cappedBuffer struct {
	limit     int
	kept      bytes.Buffer
	truncated bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	room := b.limit - b.kept.Len()
	if len(p) > room {
		b.truncated = true
	}
	b.kept.Write(p[:min(len(p), room)])
	return len(p), nil
}

func (b *cappedBuffer) Bytes() []byte { return b.kept.Bytes() }

func (b *cappedBuffer) String() string { return b.kept.String() }
