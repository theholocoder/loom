package protocol

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"time"
	"unicode/utf8"

	"github.com/theholocoder/loom/bridge/proc"
	"github.com/theholocoder/loom/bridge/shellenv"
)

// defaultExecTimeout bounds a command whose request doesn't say otherwise.
const defaultExecTimeout = 30 * time.Second

const (
	// maxStdout bounds what is kept of an exec command's stdout.
	maxStdout = 6 << 20
	// maxEncodedStdout and maxEncodedStderr bound what each takes in the
	// answer's JSON, together within MaxFrameSize.
	maxEncodedStdout = 13 << 20
	maxEncodedStderr = 2 << 20
	// maxOutput bounds what is kept of any other output.
	maxOutput = 1 << 20
)

type execParams struct {
	// Command is looked up on the Environment's PATH.
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	TimeoutMs int      `json:"timeoutMs"`
	// Cwd is the directory to run in; empty means the bridge's own. An older
	// bridge ignores the field and runs in its own directory.
	Cwd string `json:"cwd,omitempty"`
}

type execResult struct {
	// Path is where Command was found.
	Path     string `json:"path"`
	ExitCode int    `json:"exitCode"`
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	// StdoutTruncated says Stdout is only the start of what the command printed.
	StdoutTruncated bool `json:"stdoutTruncated,omitempty"`
}

// runCommand runs a command to completion in env, with no stdin, in the C
// locale: what it prints is for Loom to parse, and its messages are then in
// English whatever the user's language. A command not on the PATH is a not_found error; one that outlives its timeout is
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
	cmd := exec.CommandContext(ctx, path, params.Args...)
	cmd.Dir = params.Cwd
	// The last LC_ALL wins; it overrides LANG and LC_*, and gettext then
	// ignores LANGUAGE.
	cmd.Env = append(env.ForTools(), "LC_ALL=C")
	proc.Isolate(cmd)
	cmd.WaitDelay = time.Second
	stdout, stderr := &cappedBuffer{limit: maxStdout}, &cappedBuffer{limit: maxOutput}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	err = cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, &Error{Code: "timeout", Message: fmt.Sprintf("%s did not finish within %v", params.Command, timeout)}
	}
	if ctx.Err() != nil {
		return nil, &Error{Code: "cancelled", Message: "the bridge is shutting down"}
	}
	var exit *exec.ExitError
	// ErrWaitDelay: the command exited, but something it started kept its
	// output open; what it printed before exiting still counts.
	if err != nil && !errors.As(err, &exit) && !errors.Is(err, exec.ErrWaitDelay) {
		return nil, &Error{Code: "exec_failed", Message: err.Error()}
	}
	out, whole := fitEncoded(stdout.String(), maxEncodedStdout)
	errOut, _ := fitEncoded(stderr.String(), maxEncodedStderr)
	return &execResult{Path: path, ExitCode: cmd.ProcessState.ExitCode(), Stdout: out, Stderr: errOut, StdoutTruncated: stdout.truncated || !whole}, nil
}

// fitEncoded is as much of the start of text as JSON writes in limit bytes,
// and whether that is all of it.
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

// encodedSize is the most bytes JSON writes a rune of width bytes in.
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
