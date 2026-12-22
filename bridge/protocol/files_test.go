package protocol_test

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/protocol"
)

func write(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
}

func TestTheHandshakeReportsTheUsersHome(t *testing.T) {
	p := startBridgeOn(t, protocol.Machine{Home: "/home/dev"})

	result := p.call(1, "handshake", nil)

	if result["home"] != "/home/dev" {
		t.Fatalf("handshake home = %v, want /home/dev", result["home"])
	}
}

func TestFilesExistSaysWhetherAPathIsTaken(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "taken", "file"), "x", 0o644)
	p := startBridge(t)

	for i, c := range []struct {
		path string
		want bool
	}{
		{filepath.Join(dir, "taken"), true},
		{filepath.Join(dir, "taken", "file"), true},
		{filepath.Join(dir, "free"), false},
	} {
		if got := p.call(i+1, "files.exists", map[string]any{"path": c.path})["exists"]; got != c.want {
			t.Errorf("files.exists %s = %v, want %v", c.path, got, c.want)
		}
	}
}

func TestFilesExistFollowingLinksSaysALinkToNothingIsFree(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("making a symlink on Windows needs Developer Mode")
	}
	dir := t.TempDir()
	write(t, filepath.Join(dir, "real"), "x", 0o644)
	if err := os.Symlink(filepath.Join(dir, "real"), filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(dir, "gone"), filepath.Join(dir, "dangling")); err != nil {
		t.Fatal(err)
	}
	p := startBridge(t)

	for i, c := range []struct {
		path   string
		follow bool
		want   bool
	}{
		{filepath.Join(dir, "link"), true, true},
		{filepath.Join(dir, "dangling"), true, false},
		{filepath.Join(dir, "dangling"), false, true},
	} {
		if got := p.call(i+1, "files.exists", map[string]any{"path": c.path, "follow": c.follow})["exists"]; got != c.want {
			t.Errorf("files.exists %s following links %v = %v, want %v", c.path, c.follow, got, c.want)
		}
	}
}

func TestFilesCheckFolderTakesAFolderOrOneThatCouldBeMadeLeavingNothing(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "there", "file"), "x", 0o644)
	p := startBridge(t)

	p.call(1, "files.checkFolder", map[string]any{"path": filepath.Join(dir, "there")})
	p.call(2, "files.checkFolder", map[string]any{"path": filepath.Join(dir, "loom", "worktrees")})

	if _, err := os.Lstat(filepath.Join(dir, "loom")); !os.IsNotExist(err) {
		t.Fatalf("files.checkFolder left %s behind: %v", filepath.Join(dir, "loom"), err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "there", "file")); err != nil {
		t.Fatalf("files.checkFolder touched what was there: %v", err)
	}
}

func TestFilesCheckFolderUnderAFileIsAnError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "taken")
	write(t, path, "x", 0o644)
	p := startBridge(t)

	p.send(map[string]any{"id": 1, "method": "files.checkFolder", "params": map[string]any{"path": filepath.Join(path, "worktrees")}})

	errObj, ok := p.response(1)["error"].(map[string]any)
	if !ok || errObj["code"] != "not_a_folder" {
		t.Fatalf("reply error = %v, want not_a_folder", errObj)
	}
}

func gitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command("git", "init", "--quiet", dir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init: %v\n%s", err, out)
	}
	git(t, dir, "config", "core.autocrlf", "false")
	return dir
}

func startBridgeWithGit(t *testing.T) *peer {
	t.Helper()
	return startBridgeOn(t, protocol.Machine{Environ: os.Environ()})
}

func TestFilesCopyIncludedCopiesTheFilesAWorktreeincludeMatchesThatGitIgnores(t *testing.T) {
	checkout, worktree := gitRepo(t), t.TempDir()
	write(t, filepath.Join(checkout, ".gitignore"), ".env*\n!.env.example\nnode_modules/\ncache/\n", 0o644)
	write(t, filepath.Join(checkout, ".worktreeinclude"), ".env*\nnotes.txt\n", 0o644)
	write(t, filepath.Join(checkout, "web", ".worktreeinclude"), "node_modules/\n", 0o644)
	write(t, filepath.Join(checkout, ".env"), "SECRET=1\n", 0o600)
	write(t, filepath.Join(checkout, ".env.example"), "SECRET=\n", 0o644)
	write(t, filepath.Join(checkout, "notes.txt"), "draft\n", 0o644)
	write(t, filepath.Join(checkout, "web", "node_modules", "left-pad", "index.js"), "pad\n", 0o644)
	write(t, filepath.Join(checkout, "node_modules", "react", "index.js"), "react\n", 0o644)
	write(t, filepath.Join(checkout, "cache", ".env"), "CACHED=1\n", 0o644)
	write(t, filepath.Join(checkout, "cache", ".env ünï cödé"), "ODD=1\n", 0o644)
	p := startBridgeWithGit(t)

	result := p.call(1, "files.copyIncluded", map[string]any{"checkout": checkout, "worktree": worktree})

	if result["copied"] != float64(4) {
		t.Errorf("copied = %v, want 4", result["copied"])
	}
	for path, want := range map[string]string{".env": "SECRET=1\n", "web/node_modules/left-pad/index.js": "pad\n", "cache/.env": "CACHED=1\n", "cache/.env ünï cödé": "ODD=1\n"} {
		got, err := os.ReadFile(filepath.Join(worktree, filepath.FromSlash(path)))
		if err != nil || string(got) != want {
			t.Errorf("%q = %q (%v), want %q", path, got, err, want)
		}
	}
	for _, path := range []string{".env.example", "notes.txt", "node_modules"} {
		if _, err := os.Lstat(filepath.Join(worktree, path)); !os.IsNotExist(err) {
			t.Errorf("%s was copied", path)
		}
	}
}

func TestFilesCopyIncludedKeepsModesRecreatesSymlinksAndTakesNamesLiterally(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks needs privileges on Windows, and file names can't have a ':'")
	}
	checkout, worktree := gitRepo(t), t.TempDir()
	write(t, filepath.Join(checkout, ".gitignore"), ".env*\n:*\n", 0o644)
	write(t, filepath.Join(checkout, ".worktreeinclude"), ".env*\n:*\n", 0o644)
	write(t, filepath.Join(checkout, ".env.secret"), "SECRET=1\n", 0o600)
	write(t, filepath.Join(checkout, ":(icase).env"), "MAGIC=1\n", 0o644)
	if err := os.Symlink("../shared/.env", filepath.Join(checkout, ".env")); err != nil {
		t.Fatal(err)
	}
	p := startBridgeWithGit(t)

	p.call(1, "files.copyIncluded", map[string]any{"checkout": checkout, "worktree": worktree})

	if target, err := os.Readlink(filepath.Join(worktree, ".env")); err != nil || target != "../shared/.env" {
		t.Errorf("link = %q (%v), want ../shared/.env", target, err)
	}
	if info, err := os.Stat(filepath.Join(worktree, ".env.secret")); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf(".env.secret = %v (%v), want mode 0600", info, err)
	}
	if got, err := os.ReadFile(filepath.Join(worktree, ":(icase).env")); err != nil || string(got) != "MAGIC=1\n" {
		t.Errorf(":(icase).env = %q (%v), want MAGIC=1", got, err)
	}
}

func TestFilesCopyIncludedOutsideARepositoryIsAnError(t *testing.T) {
	p := startBridgeWithGit(t)

	p.send(map[string]any{"id": 1, "method": "files.copyIncluded", "params": map[string]any{"checkout": t.TempDir(), "worktree": t.TempDir()}})

	errObj, ok := p.response(1)["error"].(map[string]any)
	if !ok || errObj["code"] != "list_failed" {
		t.Fatalf("reply error = %v, want list_failed", errObj)
	}
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=Dev", "-c", "user.email=dev@example.com"}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func TestFilesCopyUncommittedMakesAWorktreeMatchAnotherWithoutItsIgnoredFiles(t *testing.T) {
	from := gitRepo(t)
	write(t, filepath.Join(from, ".gitignore"), "node_modules/\n", 0o644)
	write(t, filepath.Join(from, "changed.txt"), "before\n", 0o644)
	write(t, filepath.Join(from, "staged.txt"), "before\n", 0o644)
	write(t, filepath.Join(from, "deleted.txt"), "gone\n", 0o644)
	write(t, filepath.Join(from, "became-folder"), "a file\n", 0o644)
	write(t, filepath.Join(from, "became-file", "inside.txt"), "inside\n", 0o644)
	write(t, filepath.Join(from, "same.txt"), "same\n", 0o644)
	git(t, from, "add", "--all")
	git(t, from, "commit", "--quiet", "-m", "start")
	to := filepath.Join(t.TempDir(), "copy")
	git(t, from, "worktree", "add", "--quiet", "-b", "copy", to)
	write(t, filepath.Join(from, "changed.txt"), "after\n", 0o644)
	write(t, filepath.Join(from, "staged.txt"), "after\n", 0o644)
	git(t, from, "add", "staged.txt")
	for _, path := range []string{"deleted.txt", "became-folder", "became-file"} {
		if err := os.RemoveAll(filepath.Join(from, path)); err != nil {
			t.Fatal(err)
		}
	}
	write(t, filepath.Join(from, "became-folder", "new.txt"), "new\n", 0o644)
	write(t, filepath.Join(from, "became-file"), "a file now\n", 0o644)
	write(t, filepath.Join(from, "new ünï.txt"), "untracked\n", 0o644)
	write(t, filepath.Join(from, "node_modules", "pad.js"), "pad\n", 0o644)
	before := git(t, from, "status", "--porcelain")
	p := startBridgeWithGit(t)

	p.call(1, "files.copyUncommitted", map[string]any{"from": from, "to": to})

	for path, want := range map[string]string{"changed.txt": "after\n", "staged.txt": "after\n", "became-folder/new.txt": "new\n", "became-file": "a file now\n", "new ünï.txt": "untracked\n", "same.txt": "same\n"} {
		got, err := os.ReadFile(filepath.Join(to, filepath.FromSlash(path)))
		if err != nil || string(got) != want {
			t.Errorf("%q = %q (%v), want %q", path, got, err, want)
		}
	}
	for _, path := range []string{"deleted.txt", "node_modules"} {
		if _, err := os.Lstat(filepath.Join(to, path)); !os.IsNotExist(err) {
			t.Errorf("%s is in the copy", path)
		}
	}
	if after := git(t, from, "status", "--porcelain"); after != before {
		t.Errorf("the source changed from\n%s\nto\n%s", before, after)
	}
}

func worktreeCopyOf(t *testing.T, from string) string {
	t.Helper()
	to := filepath.Join(t.TempDir(), "copy")
	git(t, from, "worktree", "add", "--quiet", "-b", "copy", to)
	return to
}

func TestFilesCopyUncommittedBringsWhatTheSourceCommittedSinceTheCopyStarted(t *testing.T) {
	from := gitRepo(t)
	write(t, filepath.Join(from, "app.txt"), "before\n", 0o644)
	git(t, from, "add", "--all")
	git(t, from, "commit", "--quiet", "-m", "start")
	to := worktreeCopyOf(t, from)
	write(t, filepath.Join(from, "app.txt"), "after\n", 0o644)
	git(t, from, "commit", "--quiet", "-am", "meanwhile")
	p := startBridgeWithGit(t)

	p.call(1, "files.copyUncommitted", map[string]any{"from": from, "to": to})

	if got, err := os.ReadFile(filepath.Join(to, "app.txt")); err != nil || string(got) != "after\n" {
		t.Fatalf("app.txt = %q (%v), want what the source committed", got, err)
	}
}

func TestFilesCopyUncommittedTakesFilesNoLongerTrackedUnlessIgnored(t *testing.T) {
	from := gitRepo(t)
	write(t, filepath.Join(from, "kept.txt"), "kept\n", 0o644)
	write(t, filepath.Join(from, "secret.env"), "secret\n", 0o644)
	git(t, from, "add", "--all")
	git(t, from, "commit", "--quiet", "-m", "start")
	to := worktreeCopyOf(t, from)
	git(t, from, "rm", "--quiet", "--cached", "kept.txt", "secret.env")
	write(t, filepath.Join(from, ".gitignore"), "secret.env\n", 0o644)
	p := startBridgeWithGit(t)

	p.call(1, "files.copyUncommitted", map[string]any{"from": from, "to": to})

	if got, err := os.ReadFile(filepath.Join(to, "kept.txt")); err != nil || string(got) != "kept\n" {
		t.Errorf("kept.txt = %q (%v), want it copied", got, err)
	}
	if _, err := os.Lstat(filepath.Join(to, "secret.env")); !os.IsNotExist(err) {
		t.Error("secret.env, now ignored, is in the copy")
	}
}

func TestFilesCopyUncommittedTakesAFolderReplacedByALinkToIt(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need a privilege on Windows")
	}
	from := gitRepo(t)
	write(t, filepath.Join(from, "dir", "a.txt"), "a\n", 0o644)
	git(t, from, "add", "--all")
	git(t, from, "commit", "--quiet", "-m", "start")
	to := worktreeCopyOf(t, from)
	if err := os.Rename(filepath.Join(from, "dir"), filepath.Join(from, "other")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("other", filepath.Join(from, "dir")); err != nil {
		t.Fatal(err)
	}
	p := startBridgeWithGit(t)

	p.call(1, "files.copyUncommitted", map[string]any{"from": from, "to": to})

	if target, err := os.Readlink(filepath.Join(to, "dir")); err != nil || target != "other" {
		t.Errorf("dir links to %q (%v), want other", target, err)
	}
	if got, err := os.ReadFile(filepath.Join(to, "other", "a.txt")); err != nil || string(got) != "a\n" {
		t.Errorf("other/a.txt = %q (%v)", got, err)
	}
}

func TestFilesCopyUncommittedOutsideARepositoryIsAnError(t *testing.T) {
	p := startBridgeWithGit(t)

	p.send(map[string]any{"id": 1, "method": "files.copyUncommitted", "params": map[string]any{"from": t.TempDir(), "to": t.TempDir()}})

	errObj, ok := p.response(1)["error"].(map[string]any)
	if !ok || errObj["code"] != "list_failed" {
		t.Fatalf("reply error = %v, want list_failed", errObj)
	}
}

func TestFilesWriteWritesAFileCreatingItsFolders(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "attachments", "7", "notes.txt")
	p := startBridge(t)

	// JSON carries bytes as base64: "aGVsbG8K" is "hello\n".
	p.call(1, "files.write", map[string]any{"path": path, "data": "aGVsbG8K"})

	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "hello\n" {
		t.Fatalf("files.write wrote %q, want %q", got, "hello\n")
	}
}

func TestFilesWriteReplacesAFileAlreadyThere(t *testing.T) {
	path := filepath.Join(t.TempDir(), "notes.txt")
	write(t, path, "old content", 0o644)
	p := startBridge(t)

	p.call(1, "files.write", map[string]any{"path": path, "data": "bmV3"})

	if got, _ := os.ReadFile(path); string(got) != "new" {
		t.Fatalf("files.write left %q, want %q", got, "new")
	}
}

func TestFilesWriteNeedsAPath(t *testing.T) {
	p := startBridge(t)

	p.send(map[string]any{"id": 1, "method": "files.write", "params": map[string]any{"data": "eA=="}})

	if code := p.response(1)["error"].(map[string]any)["code"]; code != "bad_params" {
		t.Fatalf("files.write without a path: error %v, want bad_params", code)
	}
}

func TestFilesStatReadsEachPathsSizeAndTime(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "src", "a.txt"), "abc", 0o644)
	when := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := os.Chtimes(filepath.Join(dir, "src", "a.txt"), when, when); err != nil {
		t.Fatal(err)
	}
	p := startBridge(t)

	files := p.call(1, "files.stat", map[string]any{"root": dir, "paths": []string{"src/a.txt", "gone.txt", "../escape"}})["files"].([]any)

	if len(files) != 3 {
		t.Fatalf("files.stat gave %d entries, want 3", len(files))
	}
	first := files[0].(map[string]any)
	if first["size"] != float64(3) || first["mtimeNs"] != float64(when.UnixNano()) {
		t.Errorf("files.stat src/a.txt = %v, want size 3 and mtime %d", first, when.UnixNano())
	}
	if files[1] != nil || files[2] != nil {
		t.Errorf("files.stat of a missing path and one outside the root = %v, %v, want null", files[1], files[2])
	}
}

func TestFilesStatNeedsARoot(t *testing.T) {
	p := startBridge(t)

	p.send(map[string]any{"id": 1, "method": "files.stat", "params": map[string]any{"paths": []string{"a"}}})

	if code := p.response(1)["error"].(map[string]any)["code"]; code != "bad_params" {
		t.Fatalf("files.stat without a root: error %v, want bad_params", code)
	}
}

func TestListNamesWhatAFolderHoldsAndNothingForAFolderThatIsNot(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "0.112.0"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes.md"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	p := startBridge(t)

	listed := p.call(1, "files.list", map[string]any{"path": dir})["names"]
	missing := p.call(2, "files.list", map[string]any{"path": filepath.Join(dir, "absent")})["names"]

	if fmt.Sprint(listed) != "[0.112.0 notes.md]" {
		t.Errorf("files.list = %v, want [0.112.0 notes.md]", listed)
	}
	if fmt.Sprint(missing) != "[]" {
		t.Errorf("files.list of a missing folder = %v, want []", missing)
	}
}
