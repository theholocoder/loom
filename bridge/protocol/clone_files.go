package protocol

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/theholocoder/loom/bridge/shellenv"
)

const (
	ignoredTimeout    = time.Minute
	maxIgnoredEntries = 1_000
	maxIgnoredWalked  = 100_000
	maxFolderFiles    = 10_000
	maxIgnoredRead    = 4 << 20
)

func checkInsidePath(name string) *Error {
	refused := &Error{Code: "unsafe_path", Message: fmt.Sprintf("Loom refuses the path %q", name)}
	if !filepath.IsLocal(filepath.FromSlash(name)) || path.Clean(name) != name || name == "." || strings.ContainsRune(name, 0) {
		return refused
	}
	if runtime.GOOS == "windows" && strings.ContainsAny(name, `\:`) {
		return refused
	}
	if slices.ContainsFunc(strings.Split(name, "/"), isGitFolderName) {
		return refused
	}
	return nil
}

func isGitFolderName(name string) bool {
	name = strings.ToLower(strings.TrimRight(name, ". "))
	return name == ".git" || shortGitName.MatchString(name)
}

var shortGitName = regexp.MustCompile(`^git~\d+$`)

func checkFolderInside(root *os.Root, folder string) *Error {
	unsafe := &Error{Code: "unsafe_path", Message: fmt.Sprintf("Loom refuses the folder %q: it leads elsewhere", folder)}
	info, err := root.Lstat(folder)
	if errors.Is(err, fs.ErrNotExist) {
		return &Error{Code: "no_directory", Message: fmt.Sprintf("the folder %q doesn't exist", folder)}
	}
	if err != nil || !info.IsDir() {
		return unsafe
	}
	if git, err := root.Lstat(".git"); err == nil && os.SameFile(git, info) {
		return unsafe
	}
	return nil
}

func foldersOf(name string) []string {
	var folders []string
	for i, r := range name {
		if r == '/' {
			folders = append(folders, name[:i])
		}
	}
	return folders
}

type cloneFileParams struct {
	Clone      string `json:"clone"`
	Path       string `json:"path"`
	Offset     int64  `json:"offset"`
	Data       []byte `json:"data"`
	Executable bool   `json:"executable"`
}

type cloneFileResult struct {
	Written bool `json:"written"`
}

func (cs *repositoryClones) writeFile(params cloneFileParams) (*cloneFileResult, *Error) {
	c := cs.find(params.Clone)
	if c == nil {
		return nil, unknownClone(params.Clone)
	}
	if failed := checkInsidePath(params.Path); failed != nil {
		return nil, failed
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.cloned {
		return nil, notCloned()
	}
	root, err := os.OpenRoot(filepath.Join(c.staging, clonedFolder))
	if err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	defer root.Close()
	file, failed := c.openCopied(root, params)
	if file == nil || failed != nil {
		return &cloneFileResult{}, failed
	}
	_, err = file.WriteAt(params.Data, params.Offset)
	if err := errors.Join(err, file.Close()); err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	c.copied[params.Path] = params.Offset + int64(len(params.Data))
	return &cloneFileResult{Written: true}, nil
}

func (c *repositoryClone) openCopied(root *os.Root, params cloneFileParams) (*os.File, *Error) {
	size, known := c.copied[params.Path]
	if params.Offset != 0 && (!known || params.Offset != size) {
		return nil, &Error{Code: "bad_offset", Message: fmt.Sprintf("%q has %d bytes, not %d", params.Path, size, params.Offset)}
	}
	for _, folder := range foldersOf(params.Path) {
		err := root.Mkdir(folder, 0o755)
		if err == nil {
			c.made = append(c.made, folder)
		} else if !errors.Is(err, fs.ErrExist) {
			return nil, &Error{Code: "write_failed", Message: err.Error()}
		}
		if failed := checkFolderInside(root, folder); failed != nil {
			return nil, failed
		}
	}
	flags := os.O_WRONLY
	if !known {
		flags |= os.O_CREATE | os.O_EXCL
	} else if params.Offset == 0 {
		flags |= os.O_TRUNC
	}
	file, err := root.OpenFile(params.Path, flags, modeOf(params.Executable)&0o700)
	if errors.Is(err, fs.ErrExist) {
		return nil, nil
	}
	if err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	return file, nil
}

func (c *repositoryClone) ignoreCopied(git listNames) *Error {
	info := filepath.Join(c.staging, clonedFolder, ".git", "info")
	shown := slices.Sorted(maps.Keys(c.copied))
	var failed *Error
	for _, rule := range []func(string) string{excludedFile, c.excludedMadeFolder} {
		shown, failed = notIgnored(git, shown)
		if failed != nil || len(shown) == 0 {
			return failed
		}
		if err := exclude(info, shown, rule); err != nil {
			return &Error{Code: "write_failed", Message: err.Error()}
		}
	}
	shown, failed = notIgnored(git, shown)
	if failed == nil && len(shown) > 0 {
		return &Error{Code: "not_ignored", Message: fmt.Sprintf("%q would show as a change in the clone: a .gitignore there asks git not to ignore it", shown[0])}
	}
	return failed
}

func excludedFile(name string) string {
	return "/" + excludedLiterally.Replace(name)
}

func (c *repositoryClone) excludedMadeFolder(name string) string {
	for _, folder := range foldersOf(name) {
		if slices.Contains(c.made, folder) {
			return excludedFile(folder) + "/"
		}
	}
	return excludedFile(name)
}

func notIgnored(git listNames, names []string) ([]string, *Error) {
	if len(names) == 0 {
		return nil, nil
	}
	ignored, failed := whichIgnored(git, names)
	return slices.DeleteFunc(slices.Clone(names), func(name string) bool { return ignored[name] }), failed
}

func exclude(info string, names []string, rule func(name string) string) error {
	if err := os.Mkdir(info, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	if found, err := os.Lstat(info); err != nil || !found.IsDir() {
		return errors.Join(err, fmt.Errorf("%s is not a folder", info))
	}
	target := filepath.Join(info, "exclude")
	rules, err := os.ReadFile(target)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	rules = append(rules, '\n')
	for _, name := range names {
		if !strings.ContainsAny(name, "\r\n") {
			rules = append(rules, rule(name)+"\n"...)
		}
	}
	// git copies the user's template folder as it is: a link in it would lead the rules to a file of theirs.
	if err := os.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return os.WriteFile(target, rules, 0o644)
}

var excludedLiterally = strings.NewReplacer(`\`, `\\`, "*", `\*`, "?", `\?`, "[", `\[`, " ", `\ `)

type ignoredParams struct {
	Checkout string `json:"checkout"`
	Folder   string `json:"folder"`
}

type ignoredEntry struct {
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	Folder  bool   `json:"folder,omitempty"`
	AtLeast bool   `json:"atLeast,omitempty"`
}

type ignoredResult struct {
	Entries   []ignoredEntry `json:"entries"`
	Truncated bool           `json:"truncated,omitempty"`
}

func listIgnored(ctx context.Context, env shellenv.Env, params ignoredParams) (*ignoredResult, *Error) {
	if !filepath.IsAbs(params.Checkout) {
		return nil, &Error{Code: "bad_params", Message: "files.ignored needs a checkout"}
	}
	root, err := os.OpenRoot(params.Checkout)
	if err != nil {
		return nil, &Error{Code: "list_failed", Message: err.Error()}
	}
	defer root.Close()
	left := maxIgnoredWalked
	if params.Folder != "" {
		return listIgnoredFolder(root, params.Folder, &left)
	}
	ctx, cancel := context.WithTimeout(ctx, ignoredTimeout)
	defer cancel()
	gitPath, err := env.LookPath("git")
	if err != nil {
		return nil, &Error{Code: "not_found", Message: "git is not on the PATH"}
	}
	names, failed := ignoredNames(gitLister(ctx, env, gitPath, params.Checkout))
	if stopped := interrupted(ctx, "listing the ignored files", ignoredTimeout); stopped != nil {
		return nil, stopped
	}
	if failed != nil {
		return nil, failed
	}
	slices.SortStableFunc(names, func(a, b string) int {
		return cmp.Or(cmp.Compare(ignoredRank(a), ignoredRank(b)), cmp.Compare(a, b))
	})
	result := &ignoredResult{Entries: []ignoredEntry{}}
	for _, name := range names {
		if len(result.Entries) == maxIgnoredEntries {
			result.Truncated = true
			break
		}
		clean := strings.TrimSuffix(name, "/")
		if checkInsidePath(clean) != nil {
			continue
		}
		if entry, ok := ignoredEntryAt(root, clean, &left); ok {
			result.Entries = append(result.Entries, entry)
		}
	}
	return result, nil
}

type listNames func(stdin []string, args ...string) (names []string, exitCode int, failure string)

func ignoredNames(git listNames) ([]string, *Error) {
	listed, code, failure := git(nil, "--no-optional-locks", "status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all", "--no-renames", "--ignore-submodules=all")
	if code != 0 {
		return nil, &Error{Code: "list_failed", Message: failure}
	}
	var names []string
	for _, line := range listed {
		if name, ignored := strings.CutPrefix(line, "!! "); ignored {
			names = append(names, name)
		}
	}
	return names, nil
}

func whichIgnored(git listNames, names []string) (map[string]bool, *Error) {
	asked := make([]string, len(names))
	for i, name := range names {
		asked[i] = "./" + name
	}
	found, code, failure := git(asked, "check-ignore", "--stdin", "-z")
	if code != 0 && code != 1 {
		return nil, &Error{Code: "ignore_check_failed", Message: failure}
	}
	ignored := make(map[string]bool, len(found))
	for _, name := range found {
		ignored[strings.TrimPrefix(name, "./")] = true
	}
	return ignored, nil
}

func ignoredRank(name string) int {
	if strings.HasSuffix(name, "/") {
		return 2
	}
	if base := path.Base(name); base == ".env" || strings.HasPrefix(base, ".env.") {
		return 0
	}
	return 1
}

func ignoredEntryAt(root *os.Root, name string, left *int) (ignoredEntry, bool) {
	info, err := root.Lstat(name)
	if err != nil {
		return ignoredEntry{}, false
	}
	if info.Mode().IsRegular() {
		return ignoredEntry{Path: name, Size: info.Size()}, true
	}
	if !info.IsDir() {
		return ignoredEntry{}, false
	}
	walked := walkIgnored(root, name, left, 0)
	return ignoredEntry{Path: name, Size: walked.size, Folder: true, AtLeast: walked.cut}, true
}

type walkedFolder struct {
	size  int64
	files []ignoredEntry
	cut   bool
}

func walkIgnored(root *os.Root, folder string, left *int, keep int) walkedFolder {
	var walked walkedFolder
	_ = fs.WalkDir(root.FS(), folder, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if *left == 0 {
			walked.cut = true
			return fs.SkipAll
		}
		*left--
		if entry.IsDir() && isGitFolderName(entry.Name()) {
			return fs.SkipDir
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() || isGitFolderName(entry.Name()) {
			return nil
		}
		walked.size += info.Size()
		if len(walked.files) < keep {
			walked.files = append(walked.files, ignoredEntry{Path: name, Size: info.Size()})
		} else if keep > 0 {
			walked.cut = true
			return fs.SkipAll
		}
		return nil
	})
	return walked
}

func listIgnoredFolder(root *os.Root, folder string, left *int) (*ignoredResult, *Error) {
	if failed := checkInsidePath(folder); failed != nil {
		return nil, failed
	}
	for _, name := range append(foldersOf(folder), folder) {
		if failed := checkFolderInside(root, name); failed != nil {
			return nil, failed
		}
	}
	walked := walkIgnored(root, folder, left, maxFolderFiles)
	return &ignoredResult{Entries: append([]ignoredEntry{}, walked.files...), Truncated: walked.cut}, nil
}

type readIgnoredParams struct {
	Checkout string `json:"checkout"`
	Path     string `json:"path"`
	Offset   int64  `json:"offset"`
	Length   int    `json:"length"`
}

type readIgnoredResult struct {
	Data       []byte `json:"data"`
	Size       int64  `json:"size"`
	Executable bool   `json:"executable,omitempty"`
}

func readIgnored(ctx context.Context, env shellenv.Env, params readIgnoredParams) (*readIgnoredResult, *Error) {
	if !filepath.IsAbs(params.Checkout) || params.Offset < 0 || params.Length <= 0 || params.Length > maxIgnoredRead {
		return nil, &Error{Code: "bad_params", Message: "files.readIgnored needs a checkout, an offset and a length"}
	}
	if failed := checkInsidePath(params.Path); failed != nil {
		return nil, failed
	}
	if failed := checkIgnored(ctx, env, params.Checkout, params.Path); failed != nil {
		return nil, failed
	}
	root, err := os.OpenRoot(params.Checkout)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	defer root.Close()
	for _, folder := range foldersOf(params.Path) {
		if failed := checkFolderInside(root, folder); failed != nil {
			return nil, failed
		}
	}
	info, err := root.Lstat(params.Path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if !info.Mode().IsRegular() {
		return nil, &Error{Code: "unsafe_path", Message: fmt.Sprintf("%q is not a file", params.Path)}
	}
	file, err := root.Open(params.Path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	defer file.Close()
	data := make([]byte, params.Length)
	read, err := file.ReadAt(data, params.Offset)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	return &readIgnoredResult{Data: data[:read], Size: info.Size(), Executable: runtime.GOOS != "windows" && info.Mode()&0o100 != 0}, nil
}

func checkIgnored(ctx context.Context, env shellenv.Env, checkout, name string) *Error {
	gitPath, err := env.LookPath("git")
	if err != nil {
		return &Error{Code: "not_found", Message: "git is not on the PATH"}
	}
	ignored, failed := whichIgnored(gitLister(ctx, env, gitPath, checkout), []string{name})
	if failed != nil {
		return failed
	}
	if !ignored[name] {
		return &Error{Code: "not_ignored", Message: fmt.Sprintf("git doesn't ignore %q", name)}
	}
	return nil
}
