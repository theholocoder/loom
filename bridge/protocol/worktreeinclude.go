package protocol

import (
	"bytes"
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

const defaultCopyTimeout = 5 * time.Minute

type copyIncludedParams struct {
	Checkout  string `json:"checkout"`
	Worktree  string `json:"worktree"`
	TimeoutMs int    `json:"timeoutMs"`
}

type copyResult struct {
	Copied int `json:"copied"`
}

// gitLister runs git in dir and splits the NUL-separated names it prints.
func gitLister(ctx context.Context, env shellenv.Env, gitPath, dir string) func(stdin []string, args ...string) (names []string, exitCode int, failure string) {
	return func(stdin []string, args ...string) (names []string, exitCode int, failure string) {
		cmd := toolCommand(ctx, env, gitPath, append([]string{"-C", dir}, args...)...)
		cmd.Stdin = strings.NewReader(strings.Join(stdin, "\x00"))
		var out bytes.Buffer
		errOut := &cappedBuffer{limit: maxOutput}
		cmd.Stdout, cmd.Stderr = &out, errOut
		if err := cmd.Run(); !exited(err) {
			return nil, -1, err.Error()
		}
		exitCode = cmd.ProcessState.ExitCode()
		failure = strings.TrimSpace(errOut.String())
		if failure == "" {
			failure = fmt.Sprintf("git exited with code %d", exitCode)
		}
		return strings.FieldsFunc(out.String(), func(r rune) bool { return r == 0 }), exitCode, failure
	}
}

// copyIncluded copies into Worktree the files of Checkout that a
// .worktreeinclude in any folder matches and that git ignores, so the list,
// however long, never crosses the connection.
func copyIncluded(ctx context.Context, env shellenv.Env, params copyIncludedParams) (*copyResult, *Error) {
	if params.Checkout == "" || params.Worktree == "" {
		return nil, &Error{Code: "bad_params", Message: "files.copyIncluded needs a checkout and a worktree"}
	}
	gitPath, err := env.LookPath("git")
	if err != nil {
		return nil, &Error{Code: "not_found", Message: "git is not on the PATH"}
	}
	timeout := defaultCopyTimeout
	if params.TimeoutMs > 0 {
		timeout = time.Duration(params.TimeoutMs) * time.Millisecond
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	git := gitLister(ctx, env, gitPath, params.Checkout)
	const what = "copying the files .worktreeinclude asks for"

	matching, code, failure := git(nil, "ls-files", "-z", "--others", "--ignored", "--exclude-per-directory=.worktreeinclude")
	if stopped := interrupted(ctx, what, timeout); stopped != nil {
		return nil, stopped
	}
	if code != 0 {
		return nil, &Error{Code: "list_failed", Message: failure}
	}
	if len(matching) == 0 {
		return &copyResult{}, nil
	}
	// check-ignore refuses the literal pathspec magic but reads a path that
	// starts with ':' as magic; behind "./" it reads it as a plain path.
	asked := make([]string, len(matching))
	for i, path := range matching {
		asked[i] = "./" + path
	}
	ignored, code, failure := git(asked, "check-ignore", "--stdin", "-z")
	if stopped := interrupted(ctx, what, timeout); stopped != nil {
		return nil, stopped
	}
	// check-ignore exits with 1 when none of the paths is ignored.
	if code != 0 && code != 1 {
		return nil, &Error{Code: "ignore_check_failed", Message: failure}
	}
	for i, path := range ignored {
		if stopped := interrupted(ctx, what, timeout); stopped != nil {
			return nil, stopped
		}
		local := filepath.FromSlash(strings.TrimPrefix(path, "./"))
		if err := copyPath(filepath.Join(params.Checkout, local), filepath.Join(params.Worktree, local)); err != nil {
			return nil, &Error{Code: "copy_failed", Message: fmt.Sprintf("copied %d of %d files, then: %v", i, len(ignored), err)}
		}
	}
	return &copyResult{Copied: len(ignored)}, nil
}
