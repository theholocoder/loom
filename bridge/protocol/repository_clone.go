package protocol

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

const (
	cloneFolderPrefix = ".loom-clone-"
	clonedFolder      = "r"
	cloneProtocols    = "https:ssh"
	maxCloneLine      = 64 << 10
	abandonedAfter    = 7 * 24 * time.Hour
)

type repositoryClones struct {
	mu   sync.Mutex
	open map[string]*repositoryClone
}

type repositoryClone struct {
	path     string
	cancel   context.CancelFunc
	finished chan struct{}

	mu      sync.Mutex
	staging string
	parents []string
	cloned  bool
	copied  map[string]int64
	made    []string
}

func newRepositoryClones() *repositoryClones {
	return &repositoryClones{open: map[string]*repositoryClone{}}
}

type cloneCheckParams struct {
	Path string `json:"path"`
}

type cloneCheckResult struct {
	InUse bool `json:"inUse"`
}

func checkCloneFolder(params cloneCheckParams) (*cloneCheckResult, *Error) {
	if !filepath.IsAbs(params.Path) {
		return nil, &Error{Code: "bad_params", Message: "clone.check needs a whole path"}
	}
	if failed := refuseGitFolder(params.Path); failed != nil {
		return nil, failed
	}
	inUse, err := folderInUse(params.Path)
	if err != nil {
		return nil, &Error{Code: "stat_failed", Message: err.Error()}
	}
	return &cloneCheckResult{InUse: inUse}, nil
}

func refuseGitFolder(folder string) *Error {
	if slices.ContainsFunc(strings.Split(filepath.ToSlash(folder), "/"), isGitFolderName) {
		return &Error{Code: "unsafe_path", Message: fmt.Sprintf("%s is a folder of git's own", folder)}
	}
	return nil
}

type cloneRunParams struct {
	Clone string `json:"clone"`
	URL   string `json:"url"`
	Path  string `json:"path"`
}

type cloneRunResult struct {
	ExitCode int    `json:"exitCode"`
	Stderr   string `json:"stderr"`
}

type cloneProgressEvent struct {
	Clone   string `json:"clone"`
	Phase   string `json:"phase"`
	Percent int    `json:"percent"`
}

func (cs *repositoryClones) run(ctx context.Context, env shellenv.Env, out *writer, params cloneRunParams) (*cloneRunResult, *Error) {
	if params.Clone == "" || params.URL == "" || !filepath.IsAbs(params.Path) {
		return nil, &Error{Code: "bad_params", Message: "clone.run needs a clone, a url and a whole path"}
	}
	if failed := refuseGitFolder(params.Path); failed != nil {
		return nil, failed
	}
	gitPath, err := env.LookPath("git")
	if err != nil {
		return nil, &Error{Code: "not_found", Message: "git is not on the PATH"}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	c := &repositoryClone{path: filepath.Clean(params.Path), cancel: cancel, finished: make(chan struct{}), copied: map[string]int64{}}
	if !cs.add(params.Clone, c) {
		return nil, &Error{Code: "bad_params", Message: fmt.Sprintf("a clone %q is already open", params.Clone)}
	}
	defer close(c.finished)
	cs.sweepAbandoned(filepath.Dir(c.path))
	result, failed := c.run(ctx, env, gitPath, params.URL, func(phase string, percent int) {
		_ = out.write(event{Event: "clone.progress", Params: cloneProgressEvent{Clone: params.Clone, Phase: phase, Percent: percent}})
	})
	if failed != nil || result.ExitCode != 0 {
		_ = c.remove()
		cs.take(params.Clone)
	}
	return result, failed
}

func (c *repositoryClone) run(ctx context.Context, env shellenv.Env, gitPath, url string, onProgress func(phase string, percent int)) (*cloneRunResult, *Error) {
	if failed := c.checkFree(); failed != nil {
		return nil, failed
	}
	if err := c.stage(); err != nil {
		return nil, &Error{Code: "clone_failed", Message: err.Error()}
	}
	target := filepath.Join(c.staging, clonedFolder)
	cmd := toolCommand(ctx, env, gitPath, "clone", "--progress", "--origin", "origin", "--", url, target)
	cmd.Env = append(cmd.Env, unattendedGit(ctx, env, gitPath)...)
	said := &cloneOutput{staged: target, path: c.path, onProgress: onProgress}
	cmd.Stderr = said
	err := cmd.Run()
	if ctx.Err() != nil {
		return nil, &Error{Code: "cancelled", Message: "the clone was cancelled"}
	}
	if !exited(err) {
		return nil, &Error{Code: "clone_failed", Message: err.Error()}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.cloned = cmd.ProcessState.ExitCode() == 0
	return &cloneRunResult{ExitCode: cmd.ProcessState.ExitCode(), Stderr: said.text()}, nil
}

func (c *repositoryClone) checkFree() *Error {
	inUse, err := folderInUse(c.path)
	if err != nil {
		return &Error{Code: "clone_failed", Message: err.Error()}
	}
	if inUse {
		return &Error{Code: "folder_in_use", Message: fmt.Sprintf("%s already exists and isn't an empty folder", c.path)}
	}
	return nil
}

func (c *repositoryClone) stage() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	parent := filepath.Dir(c.path)
	c.parents = missingFolders(parent)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	staging, err := os.MkdirTemp(parent, cloneFolderPrefix+"*")
	c.staging = staging
	return err
}

func (c *repositoryClone) remove() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.cloned = false
	if c.staging != "" {
		if err := removeAll(c.staging); err != nil {
			return err
		}
	}
	for _, dir := range c.parents {
		_ = os.Remove(dir)
	}
	c.parents = nil
	return nil
}

func folderInUse(path string) (bool, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.IsDir() {
		return true, nil
	}
	entries, err := os.ReadDir(path)
	return len(entries) > 0, err
}

func missingFolders(path string) []string {
	var missing []string
	for dir := path; ; dir = filepath.Dir(dir) {
		if _, err := os.Lstat(dir); !errors.Is(err, fs.ErrNotExist) {
			return missing
		}
		missing = append(missing, dir)
		if filepath.Dir(dir) == dir {
			return missing
		}
	}
}

func unattendedGit(ctx context.Context, env shellenv.Env, gitPath string) []string {
	return []string{
		"GIT_ALLOW_PROTOCOL=" + cloneProtocols,
		"GIT_TERMINAL_PROMPT=0",
		"GIT_ASKPASS=",
		"SSH_ASKPASS=",
		"SSH_ASKPASS_REQUIRE=never",
		"GCM_INTERACTIVE=never",
		"GIT_SSH_COMMAND=" + unattendedSSH(sshCommand(ctx, env, gitPath)),
	}
}

func sshCommand(ctx context.Context, env shellenv.Env, gitPath string) string {
	if command := env.Get("GIT_SSH_COMMAND"); command != "" {
		return command
	}
	outsideAnyRepository := toolCommand(ctx, env, gitPath, "config", "--get", "core.sshCommand")
	outsideAnyRepository.Env = append(outsideAnyRepository.Env, "GIT_DIR="+os.DevNull)
	if configured, err := outsideAnyRepository.Output(); err == nil {
		if command := strings.TrimSpace(string(configured)); command != "" {
			return command
		}
	}
	if program := env.Get("GIT_SSH"); program != "" {
		return "'" + strings.ReplaceAll(program, "'", `'\''`) + "'"
	}
	return "ssh"
}

var plink = regexp.MustCompile(`(?i)plink(\.exe)?['"]?(\s|$)`)

func unattendedSSH(command string) string {
	if plink.MatchString(command) {
		return command + " -batch"
	}
	return command + " -o BatchMode=yes"
}

var (
	cloneProgressLine = regexp.MustCompile(`^(?:remote: )?([A-Z][a-z]+ [a-z]+): +(\d+)%`)
	urlCredentials    = regexp.MustCompile(`(?i)([a-z][a-z0-9+.-]*://)[^\s'"]*@`)
	clonePhases       = map[string]string{"Receiving objects": "receiving", "Resolving deltas": "resolving", "Updating files": "checking-out"}
)

type cloneOutput struct {
	staged     string
	path       string
	onProgress func(phase string, percent int)
	line       []byte
	kept       tailBuffer
	phase      string
	percent    int
}

func (o *cloneOutput) Write(p []byte) (int, error) {
	for _, b := range p {
		if b == '\r' || b == '\n' {
			o.endLine()
		} else if len(o.line) <= maxCloneLine {
			o.line = append(o.line, b)
		}
	}
	return len(p), nil
}

func (o *cloneOutput) text() string {
	o.endLine()
	return strings.TrimSpace(o.kept.String())
}

func (o *cloneOutput) endLine() {
	line := string(bytes.TrimSpace(o.line))
	tooLong := len(o.line) > maxCloneLine
	o.line = o.line[:0]
	if line == "" || tooLong || strings.HasPrefix(line, "Cloning into ") {
		return
	}
	if progress := cloneProgressLine.FindStringSubmatch(line); progress != nil {
		o.progressed(clonePhases[progress[1]], progress[2])
		return
	}
	line = urlCredentials.ReplaceAllString(line, "$1")
	for _, staged := range []string{o.staged, filepath.ToSlash(o.staged)} {
		line = strings.ReplaceAll(line, staged, o.path)
	}
	_, _ = o.kept.Write([]byte(line + "\n"))
}

func (o *cloneOutput) progressed(phase, digits string) {
	percent, err := strconv.Atoi(digits)
	if phase == "" || err != nil || phase == o.phase && percent == o.percent {
		return
	}
	o.phase, o.percent = phase, percent
	o.onProgress(phase, percent)
}

type cloneParams struct {
	Clone string `json:"clone"`
}

func (cs *repositoryClones) place(ctx context.Context, env shellenv.Env, params cloneParams) (*struct{}, *Error) {
	c := cs.find(params.Clone)
	if c == nil {
		return nil, unknownClone(params.Clone)
	}
	if failed := c.place(ctx, env); failed != nil {
		return nil, failed
	}
	cs.take(params.Clone)
	return &struct{}{}, nil
}

func (c *repositoryClone) place(ctx context.Context, env shellenv.Env) *Error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.cloned {
		return notCloned()
	}
	gitPath, err := env.LookPath("git")
	if err != nil {
		return &Error{Code: "not_found", Message: "git is not on the PATH"}
	}
	if failed := c.ignoreCopied(gitLister(ctx, env, gitPath, filepath.Join(c.staging, clonedFolder))); failed != nil {
		return failed
	}
	if failed := c.checkFree(); failed != nil {
		return failed
	}
	if err := os.Remove(c.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return &Error{Code: "clone_failed", Message: err.Error()}
	}
	if err := renameFolder(filepath.Join(c.staging, clonedFolder), c.path); err != nil {
		return &Error{Code: "clone_failed", Message: err.Error()}
	}
	c.cloned = false
	_ = removeAll(c.staging)
	return nil
}

func renameFolder(from, to string) error {
	err := os.Rename(from, to)
	for _, wait := range removeRetryWaits {
		if err == nil || !isBusy(err) {
			return err
		}
		time.Sleep(wait)
		err = os.Rename(from, to)
	}
	return err
}

func (cs *repositoryClones) discard(params cloneParams) (*struct{}, *Error) {
	c := cs.find(params.Clone)
	if c == nil {
		return &struct{}{}, nil
	}
	c.cancel()
	<-c.finished
	if err := c.remove(); err != nil {
		return nil, &Error{Code: "remove_failed", Message: err.Error()}
	}
	cs.take(params.Clone)
	return &struct{}{}, nil
}

func (cs *repositoryClones) discardAll() {
	cs.mu.Lock()
	ids := make([]string, 0, len(cs.open))
	for id := range cs.open {
		ids = append(ids, id)
	}
	cs.mu.Unlock()
	for _, id := range ids {
		_, _ = cs.discard(cloneParams{Clone: id})
	}
}

func (cs *repositoryClones) sweepAbandoned(parent string) {
	siblings, _ := os.ReadDir(parent)
	for _, sibling := range siblings {
		staging := filepath.Join(parent, sibling.Name())
		if !strings.HasPrefix(sibling.Name(), cloneFolderPrefix) || !sibling.IsDir() || cs.isStaging(staging) {
			continue
		}
		info, err := sibling.Info()
		if err != nil || time.Since(info.ModTime()) < abandonedAfter {
			continue
		}
		if entries, err := os.ReadDir(staging); err == nil && len(entries) == 1 && entries[0].Name() == clonedFolder && entries[0].IsDir() {
			_ = removeAll(staging)
		}
	}
}

func (cs *repositoryClones) isStaging(folder string) bool {
	cs.mu.Lock()
	open := slices.Collect(maps.Values(cs.open))
	cs.mu.Unlock()
	return slices.ContainsFunc(open, func(c *repositoryClone) bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.staging == folder
	})
}

func (cs *repositoryClones) add(id string, c *repositoryClone) bool {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.open[id] != nil {
		return false
	}
	cs.open[id] = c
	return true
}

func (cs *repositoryClones) find(id string) *repositoryClone {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.open[id]
}

func (cs *repositoryClones) take(id string) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	delete(cs.open, id)
}

func unknownClone(id string) *Error {
	return &Error{Code: "unknown_clone", Message: fmt.Sprintf("no clone %q is open", id)}
}

func notCloned() *Error {
	return &Error{Code: "not_cloned", Message: "git hasn't finished cloning"}
}
