package protocol

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

type copyUncommittedParams struct {
	From      string `json:"from"`
	To        string `json:"to"`
	TimeoutMs int    `json:"timeoutMs"`
}

// copyUncommitted gives To, a new worktree of the same repository, the files of
// From that differ from the commit To is on, untracked ones included and
// ignored ones left out. From may have committed since To was made. It only
// reads From, its index included.
func copyUncommitted(ctx context.Context, env shellenv.Env, params copyUncommittedParams) (*copyResult, *Error) {
	if params.From == "" || params.To == "" {
		return nil, &Error{Code: "bad_params", Message: "files.copyUncommitted needs a worktree to copy from and one to copy to"}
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
	const what = "copying the uncommitted files"
	list := func(dir string, args ...string) ([]string, *Error) {
		listed, code, failure := gitLister(ctx, env, gitPath, dir)(nil, args...)
		if stopped := interrupted(ctx, what, timeout); stopped != nil {
			return nil, stopped
		}
		if code != 0 {
			return nil, &Error{Code: "list_failed", Message: failure}
		}
		return listed, nil
	}
	head, failed := list(params.To, "rev-parse", "--verify", "HEAD")
	if failed != nil {
		return nil, failed
	}
	commit := strings.TrimSpace(strings.Join(head, ""))
	differing := func(filter string) ([]string, *Error) {
		return list(params.From, "diff", "--name-only", "--no-renames", "--ignore-submodules", "--diff-filter="+filter, "-z", commit)
	}
	gone, failed := differing("D")
	if failed != nil {
		return nil, failed
	}
	changed, failed := differing("d")
	if failed != nil {
		return nil, failed
	}
	untracked, failed := list(params.From, "ls-files", "-z", "--others", "--exclude-standard")
	if failed != nil {
		return nil, failed
	}
	paths := slices.Concat(changed, untracked)
	slices.Sort(paths)
	paths = slices.Compact(paths)
	for _, path := range slices.Concat(gone, paths) {
		if err := removeWithEmptyFolders(params.To, filepath.FromSlash(path)); err != nil {
			return nil, &Error{Code: "copy_failed", Message: err.Error()}
		}
	}
	copied := 0
	for _, path := range paths {
		if stopped := interrupted(ctx, what, timeout); stopped != nil {
			return nil, stopped
		}
		local := filepath.FromSlash(path)
		from := filepath.Join(params.From, local)
		if info, err := os.Lstat(from); err != nil || info.IsDir() {
			continue
		}
		if err := copyPath(from, filepath.Join(params.To, local)); err != nil {
			return nil, &Error{Code: "copy_failed", Message: fmt.Sprintf("copied %d of %d files, then: %v", copied, len(paths), err)}
		}
		copied++
	}
	return &copyResult{Copied: copied}, nil
}

func removeWithEmptyFolders(root, local string) error {
	path := filepath.Join(root, local)
	if _, err := os.Lstat(path); err != nil {
		return nil
	}
	if err := os.Remove(path); err != nil {
		return err
	}
	for folder := filepath.Dir(local); folder != "."; folder = filepath.Dir(folder) {
		if os.Remove(filepath.Join(root, folder)) != nil {
			return nil
		}
	}
	return nil
}
