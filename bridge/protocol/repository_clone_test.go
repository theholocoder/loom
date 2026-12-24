package protocol_test

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/theholocoder/loom/bridge/protocol"
)

type cloneFixture struct {
	*peer
	remote string
	hold   string
	log    string
	parent string
}

const standInSSH = `#!/bin/sh
for arg in "$@"; do [ "$arg" = -G ] && exit 0; done
printf '%s\n' "$*" >> '@LOG@'
for last; do :; done
echo 'warning: a banner from https://someone:hunter2@fixture.test/app' >&2
while [ -e '@HOLD@' ]; do sleep 0.05; done
cd '@REMOTES@' && eval "git ${last#git-}"
`

func startCloning(t *testing.T, env ...string) *cloneFixture {
	t.Helper()
	dir := t.TempDir()
	remote := gitRepo(t)
	write(t, filepath.Join(remote, "README.md"), "# App\n", 0o644)
	write(t, filepath.Join(remote, "src", "main.go"), "package main\n", 0o644)
	git(t, remote, "add", ".")
	git(t, remote, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "First")
	f := &cloneFixture{remote: remote, hold: filepath.Join(dir, "hold"), log: filepath.Join(dir, "ssh.log"), parent: filepath.Join(dir, "projects")}
	script := filepath.Join(dir, "ssh.sh")
	write(t, script, strings.NewReplacer("@LOG@", filepath.ToSlash(f.log), "@HOLD@", filepath.ToSlash(f.hold), "@REMOTES@", filepath.ToSlash(filepath.Dir(remote))).Replace(standInSSH), 0o755)
	write(t, filepath.Join(dir, "gitconfig"), "[core]\n\tautocrlf = false\n", 0o644)
	environ := append(os.Environ(), "GIT_CONFIG_GLOBAL="+filepath.Join(dir, "gitconfig"), "GIT_SSH_COMMAND=sh '"+filepath.ToSlash(script)+"'")
	f.peer = startBridgeOn(t, protocol.Machine{Environ: append(environ, env...)})
	return f
}

func (f *cloneFixture) url() string {
	return "git@fixture.test:" + filepath.Base(f.remote)
}

func (f *cloneFixture) cloneTo(name string) string {
	f.t.Helper()
	path := filepath.Join(f.parent, name)
	if result := f.call(1, "clone.run", map[string]any{"clone": "c1", "url": f.url(), "path": path}); result["exitCode"] != float64(0) {
		f.t.Fatalf("clone.run = %v", result)
	}
	return path
}

func (f *cloneFixture) copyFile(id int, path, content string, more ...map[string]any) map[string]any {
	f.t.Helper()
	params := map[string]any{"clone": "c1", "path": path, "offset": 0, "data": []byte(content)}
	for _, extra := range more {
		for key, value := range extra {
			params[key] = value
		}
	}
	return f.call(id, "clone.writeFile", params)
}

func (f *cloneFixture) awaitSSH() {
	f.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(f.log); err == nil {
			return
		}
	}
	f.t.Fatal("git never connected")
}

func assertNothingAt(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Fatalf("%s is still there: %v", path, err)
	}
}

func TestACloneIsAtItsPlaceOnlyOncePlaced(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")
	assertNothingAt(t, path)

	f.call(2, "clone.place", map[string]any{"clone": "c1"})

	if got := git(t, path, "status", "--porcelain"); got != "" {
		t.Errorf("status = %q, want a clean clone", got)
	}
	if got := strings.TrimSpace(git(t, path, "remote", "get-url", "origin")); got != f.url() {
		t.Errorf("origin = %q, want %q", got, f.url())
	}
	if entries, _ := os.ReadDir(f.parent); len(entries) != 1 {
		t.Errorf("%s holds %v, want only the clone", f.parent, entries)
	}
}

func TestACloneAsksSSHNotToPrompt(t *testing.T) {
	f := startCloning(t)
	f.cloneTo("app")

	if asked, _ := os.ReadFile(f.log); !strings.Contains(string(asked), "-o BatchMode=yes") {
		t.Errorf("ssh ran with %q, want BatchMode", asked)
	}
}

func TestACloneReportsItsProgress(t *testing.T) {
	f := startCloning(t)
	f.cloneTo("app")

	seen := map[any]bool{}
	for {
		event, ok := f.eventWithin(200 * time.Millisecond)
		if !ok {
			break
		}
		if event["event"] == "clone.progress" {
			params := event["params"].(map[string]any)
			if params["clone"] != "c1" {
				t.Errorf("progress of %v, want c1", params["clone"])
			}
			seen[params["phase"]] = true
		}
	}
	if !seen["receiving"] {
		t.Errorf("phases = %v, want receiving", seen)
	}
}

func TestAFailedCloneLeavesNothingAndSaysWhatGitSaidWithoutCredentials(t *testing.T) {
	f := startCloning(t)

	result := f.call(1, "clone.run", map[string]any{"clone": "c1", "url": "git@fixture.test:missing", "path": filepath.Join(f.parent, "deep", "app")})

	said, _ := result["stderr"].(string)
	if result["exitCode"] == float64(0) || !strings.Contains(said, "does not appear to be a git repository") {
		t.Fatalf("clone.run = %v, want git's own error", result)
	}
	if strings.Contains(said, "hunter2") || strings.Contains(said, "someone") || !strings.Contains(said, "https://fixture.test/app") {
		t.Errorf("stderr = %q, want its credentials gone", said)
	}
	assertNothingAt(t, f.parent)
	if errObj := f.errorOf(2, "clone.place", map[string]any{"clone": "c1"}); errObj["code"] != "unknown_clone" {
		t.Errorf("error = %v, want unknown_clone", errObj)
	}
}

func TestACloneRefusesWhatIsNotAnEncryptedNetworkProtocol(t *testing.T) {
	f := startCloning(t, "GIT_ALLOW_PROTOCOL=file:ext:http:git")
	ran := filepath.Join(f.parent, "ran")
	for i, url := range []string{f.remote, "file://" + filepath.ToSlash(f.remote), "ext::sh -c touch% " + filepath.ToSlash(ran), "http://127.0.0.1:1/app", "git://127.0.0.1:1/app"} {
		result := f.call(i+1, "clone.run", map[string]any{"clone": "c1", "url": url, "path": filepath.Join(f.parent, "app")})
		if result["exitCode"] == float64(0) || !strings.Contains(result["stderr"].(string), "not allowed") {
			t.Errorf("cloning %q = %v, want it refused", url, result)
		}
		assertNothingAt(t, f.parent)
	}
}

func TestAURLThatLooksLikeAnOptionIsNeverOne(t *testing.T) {
	f := startCloning(t)
	ran := filepath.Join(filepath.Dir(f.log), "ran")
	result := f.call(1, "clone.run", map[string]any{"clone": "c1", "url": "--upload-pack=touch " + ran, "path": filepath.Join(f.parent, "app")})
	if result["exitCode"] == float64(0) {
		t.Errorf("clone.run = %v, want it to fail", result)
	}
	assertNothingAt(t, ran)
}

func TestACloneNeverGoesInAFolderWithFiles(t *testing.T) {
	f := startCloning(t)
	taken := filepath.Join(f.parent, "app")
	write(t, filepath.Join(taken, "notes.txt"), "mine", 0o644)

	if errObj := f.errorOf(1, "clone.run", map[string]any{"clone": "c1", "url": f.url(), "path": taken}); errObj["code"] != "folder_in_use" {
		t.Fatalf("error = %v, want folder_in_use", errObj)
	}
	if got := f.call(2, "clone.check", map[string]any{"path": taken}); got["inUse"] != true {
		t.Errorf("clone.check = %v, want it in use", got)
	}
	if got := f.call(3, "clone.check", map[string]any{"path": filepath.Join(f.parent, "other")}); got["inUse"] != false {
		t.Errorf("clone.check = %v, want it free", got)
	}
}

func TestAFolderFilledDuringTheCloneIsLeftAlone(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")
	write(t, filepath.Join(path, "notes.txt"), "mine", 0o644)

	if errObj := f.errorOf(2, "clone.place", map[string]any{"clone": "c1"}); errObj["code"] != "folder_in_use" {
		t.Fatalf("error = %v, want folder_in_use", errObj)
	}
	f.call(3, "clone.discard", map[string]any{"clone": "c1"})
	if entries, _ := os.ReadDir(f.parent); len(entries) != 1 {
		t.Errorf("%s holds %v, want only the user's folder", f.parent, entries)
	}
	if got, _ := os.ReadFile(filepath.Join(path, "notes.txt")); string(got) != "mine" {
		t.Errorf("notes.txt = %q", got)
	}
}

func TestACloneTakesAnEmptyFolder(t *testing.T) {
	f := startCloning(t)
	if err := os.MkdirAll(filepath.Join(f.parent, "app"), 0o755); err != nil {
		t.Fatal(err)
	}
	path := f.cloneTo("app")
	f.call(2, "clone.place", map[string]any{"clone": "c1"})
	if _, err := os.Stat(filepath.Join(path, "README.md")); err != nil {
		t.Error(err)
	}
}

func TestDiscardingACloneUnderWayStopsGitAndLeavesNothing(t *testing.T) {
	f := startCloning(t)
	write(t, f.hold, "", 0o644)
	f.send(map[string]any{"id": 1, "method": "clone.run", "params": map[string]any{"clone": "c1", "url": f.url(), "path": filepath.Join(f.parent, "app")}})
	f.awaitSSH()

	f.call(2, "clone.discard", map[string]any{"clone": "c1"})

	if errObj, _ := f.response(1)["error"].(map[string]any); errObj["code"] != "cancelled" {
		t.Errorf("clone.run error = %v, want cancelled", errObj)
	}
	assertNothingAt(t, f.parent)
}

func TestTheBridgeLeavesNoUnfinishedCloneWhenItStops(t *testing.T) {
	f := startCloning(t)
	f.cloneTo("app")
	f.stdin.Close()
	if err := f.waitExit(); err != nil {
		t.Fatal(err)
	}
	assertNothingAt(t, f.parent)
}

func TestFilesAreCopiedIntoACloneInChunks(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")
	f.copyFile(2, "config/local/.env", "TOKEN=")
	f.copyFile(3, "config/local/.env", "abc\n", map[string]any{"offset": 6})
	f.copyFile(4, "run.sh", "#!/bin/sh\n", map[string]any{"executable": true})
	f.copyFile(5, "again.txt", "half of a lost try")
	f.copyFile(6, "again.txt", "whole")
	if errObj := f.errorOf(7, "clone.writeFile", map[string]any{"clone": "c1", "path": "run.sh", "offset": 3, "data": []byte("x")}); errObj["code"] != "bad_offset" {
		t.Errorf("error = %v, want bad_offset", errObj)
	}
	f.call(8, "clone.place", map[string]any{"clone": "c1"})

	for _, want := range []struct {
		path, content string
		mode          os.FileMode
	}{{"config/local/.env", "TOKEN=abc\n", 0o600}, {"run.sh", "#!/bin/sh\n", 0o700}, {"again.txt", "whole", 0o600}} {
		at := filepath.Join(path, filepath.FromSlash(want.path))
		if got, err := os.ReadFile(at); err != nil || string(got) != want.content {
			t.Errorf("%s = %q, %v; want %q", want.path, got, err, want.content)
		}
		if info, err := os.Stat(at); err == nil && runtime.GOOS != "windows" && info.Mode().Perm() != want.mode {
			t.Errorf("%s has mode %v, want %v", want.path, info.Mode().Perm(), want.mode)
		}
	}
}

func TestACopiedFileTheCloneDoesNotIgnoreStaysOutOfItsChanges(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")
	names := []string{".env", "odd [a] name*.txt", "#notes ", "deep/!x"}
	if runtime.GOOS == "windows" {
		names = []string{".env", "odd [a] name.txt", "deep/!x"}
	}
	for i, name := range names {
		f.copyFile(i+2, name, "TOKEN=abc")
	}
	f.call(20, "clone.place", map[string]any{"clone": "c1"})
	if got := git(t, path, "status", "--porcelain"); got != "" {
		t.Errorf("status = %q, want no change", got)
	}
	write(t, filepath.Join(path, "odd a name.txt"), "mine", 0o644)
	if got := git(t, path, "status", "--porcelain"); got == "" {
		t.Error("the rules hide more than the copied files")
	}
}

func TestACopiedFileTheRepositoryAsksToTrackFailsTheClone(t *testing.T) {
	f := startCloning(t)
	write(t, filepath.Join(f.remote, ".gitignore"), "!.env\n", 0o644)
	git(t, f.remote, "add", ".")
	git(t, f.remote, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Track it")
	path := f.cloneTo("app")
	f.copyFile(2, ".env", "TOKEN=abc")
	if errObj := f.errorOf(3, "clone.place", map[string]any{"clone": "c1"}); errObj["code"] != "not_ignored" {
		t.Errorf("clone.place error = %v, want not_ignored", errObj)
	}
	assertNothingAt(t, path)
}

func TestACopiedFolderIsIgnoredWhateverItsOwnRulesSay(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")
	f.copyFile(2, "local/.gitignore", "*\n!.gitignore\n")
	f.copyFile(3, "local/deep/key", "TOKEN=abc")
	f.copyFile(4, "src/.env", "TOKEN=abc")
	f.call(5, "clone.place", map[string]any{"clone": "c1"})
	if got := git(t, path, "status", "--porcelain"); got != "" {
		t.Errorf("status = %q, want no change", got)
	}
	write(t, filepath.Join(path, "src", "new.go"), "package main", 0o644)
	if got := git(t, path, "status", "--porcelain"); got == "" {
		t.Error("the rules hide a folder of the repository")
	}
}

func TestIgnoringACopiedFileLeavesTheUsersTemplateAlone(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("links need a privilege on Windows")
	}
	dir := t.TempDir()
	shared := filepath.Join(dir, "shared-ignore")
	write(t, shared, "*.swp\n", 0o644)
	if err := os.MkdirAll(filepath.Join(dir, "template", "info"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(shared, filepath.Join(dir, "template", "info", "exclude")); err != nil {
		t.Fatal(err)
	}
	f := startCloning(t, "GIT_TEMPLATE_DIR="+filepath.Join(dir, "template"))
	path := f.cloneTo("app")
	f.copyFile(2, ".env", "TOKEN=abc")
	f.copyFile(3, "a.swp", "x")
	f.call(4, "clone.place", map[string]any{"clone": "c1"})
	if got := git(t, path, "status", "--porcelain"); got != "" {
		t.Errorf("status = %q, want no change", got)
	}
	if kept, _ := os.ReadFile(shared); string(kept) != "*.swp\n" {
		t.Errorf("the user's own file became %q", kept)
	}
}

func TestACloneIsNeverAFolderOfGitsOwn(t *testing.T) {
	f := startCloning(t)
	for i, name := range []string{".git", ".GIT/app", "app/.git/hooks"} {
		path := filepath.Join(f.parent, filepath.FromSlash(name))
		if errObj := f.errorOf(2*i+1, "clone.check", map[string]any{"path": path}); errObj["code"] != "unsafe_path" {
			t.Errorf("clone.check %s: error = %v", name, errObj)
		}
		if errObj := f.errorOf(2*i+2, "clone.run", map[string]any{"clone": "c1", "url": f.url(), "path": path}); errObj["code"] != "unsafe_path" {
			t.Errorf("clone.run %s: error = %v", name, errObj)
		}
	}
	assertNothingAt(t, f.parent)
}

func TestACloneSweepsWhatAKilledBridgeLeftLongAgo(t *testing.T) {
	f := startCloning(t)
	long := time.Now().Add(-8 * 24 * time.Hour)
	for name, when := range map[string]time.Time{".loom-clone-1": long, ".loom-clone-2": time.Now(), ".loom-clone-mine": long} {
		inside := map[bool]string{true: "notes", false: "r"}[name == ".loom-clone-mine"]
		write(t, filepath.Join(f.parent, name, inside, ".env"), "TOKEN=abc", 0o600)
		if err := os.Chtimes(filepath.Join(f.parent, name), when, when); err != nil {
			t.Fatal(err)
		}
	}
	f.cloneTo("app")
	assertNothingAt(t, filepath.Join(f.parent, ".loom-clone-1"))
	for _, kept := range []string{".loom-clone-2", ".loom-clone-mine"} {
		if _, err := os.Stat(filepath.Join(f.parent, kept)); err != nil {
			t.Error(err)
		}
	}
}

func TestACopiedFileNeverReplacesOneOfTheRepository(t *testing.T) {
	f := startCloning(t)
	path := f.cloneTo("app")

	if got := f.copyFile(2, "README.md", "overwritten"); got["written"] != false {
		t.Errorf("clone.writeFile = %v, want it left out", got)
	}
	f.call(3, "clone.place", map[string]any{"clone": "c1"})
	if got, _ := os.ReadFile(filepath.Join(path, "README.md")); string(got) != "# App\n" {
		t.Errorf("README.md = %q", got)
	}
}

func TestACopiedFileNeverLeavesTheClone(t *testing.T) {
	f := startCloning(t)
	outside := t.TempDir()
	paths := []string{"../out", "a/../../out", "/etc/out", ".", "", "a//b", "./a", ".git/hooks/post-checkout", "sub/.GIT/config", "GIT~1/config", "README.md/a"}
	if runtime.GOOS == "windows" {
		paths = append(paths, `..\out`, `C:\out`, "a:stream", "NUL", ".git./config")
	} else {
		for name, target := range map[string]string{"out": outside, "inside": "src", "hooks": ".git/hooks"} {
			if err := os.Symlink(target, filepath.Join(f.remote, name)); err != nil {
				t.Fatal(err)
			}
			paths = append(paths, name+"/planted")
		}
		git(t, f.remote, "add", ".")
		git(t, f.remote, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Links")
	}
	f.cloneTo("app")
	for i, path := range paths {
		errObj := f.errorOf(i+2, "clone.writeFile", map[string]any{"clone": "c1", "path": path, "offset": 0, "data": []byte("x")})
		if errObj["code"] != "unsafe_path" {
			t.Errorf("writing %q: error = %v, want unsafe_path", path, errObj)
		}
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Errorf("%v landed outside the clone", entries)
	}
}

func ignoringRepo(t *testing.T) string {
	t.Helper()
	repo := gitRepo(t)
	write(t, filepath.Join(repo, ".gitignore"), ".env*\n!.env.example\nnode_modules/\n*.log\nsecrets/\n", 0o644)
	write(t, filepath.Join(repo, ".env.example"), "TOKEN=\n", 0o644)
	write(t, filepath.Join(repo, "notes.txt"), "untracked", 0o644)
	write(t, filepath.Join(repo, "build.log"), "12345", 0o644)
	write(t, filepath.Join(repo, "api", ".env.local"), "TOKEN=a\n", 0o600)
	write(t, filepath.Join(repo, "node_modules", "a", "index.js"), "123", 0o644)
	write(t, filepath.Join(repo, "node_modules", "b.js"), "4567", 0o755)
	write(t, filepath.Join(repo, "node_modules", "a", ".git", "config"), "url = https://token@host/a", 0o644)
	git(t, repo, "add", ".gitignore", ".env.example")
	return repo
}

func TestIgnoredFilesAreListedWithEnvFilesFirstAndFoldersAsOneLine(t *testing.T) {
	repo := ignoringRepo(t)
	write(t, filepath.Join(repo, "web", "deep", ".gitignore"), "/dist\n", 0o644)
	write(t, filepath.Join(repo, "web", "deep", "dist", "app.js"), "123", 0o644)
	p := startBridgeWithGit(t)

	entries := p.call(1, "files.ignored", map[string]any{"checkout": repo})["entries"].([]any)

	want := []map[string]any{
		{"path": "api/.env.local", "size": float64(8)},
		{"path": "build.log", "size": float64(5)},
		{"path": "node_modules", "size": float64(7), "folder": true},
		{"path": "web/deep/dist", "size": float64(3), "folder": true},
	}
	if len(entries) != len(want) {
		t.Fatalf("entries = %v, want %v", entries, want)
	}
	for i, entry := range entries {
		for key, value := range want[i] {
			if entry.(map[string]any)[key] != value {
				t.Errorf("entry %d = %v, want %v", i, entry, want[i])
			}
		}
	}

	inside := p.call(2, "files.ignored", map[string]any{"checkout": repo, "folder": "node_modules"})["entries"].([]any)
	if len(inside) != 2 || inside[0].(map[string]any)["path"] != "node_modules/a/index.js" || inside[1].(map[string]any)["path"] != "node_modules/b.js" {
		t.Errorf("node_modules holds %v", inside)
	}
}

func TestOnlyIgnoredFilesOfTheCheckoutAreRead(t *testing.T) {
	repo := ignoringRepo(t)
	p := startBridgeWithGit(t)
	read := func(id int, path string, offset int) map[string]any {
		return p.call(id, "files.readIgnored", map[string]any{"checkout": repo, "path": path, "offset": offset, "length": 6})
	}
	decoded := func(result map[string]any) string {
		data, _ := base64.StdEncoding.DecodeString(result["data"].(string))
		return string(data)
	}
	first, rest := read(1, "api/.env.local", 0), read(2, "api/.env.local", 6)
	if decoded(first) != "TOKEN=" || decoded(rest) != "a\n" || first["size"] != float64(8) {
		t.Errorf("read %v then %v", first, rest)
	}
	if runtime.GOOS != "windows" && read(3, "node_modules/b.js", 0)["executable"] != true {
		t.Error("node_modules/b.js lost that it can run")
	}

	refused := map[string]string{"notes.txt": "not_ignored", ".env.example": "not_ignored", "../out": "unsafe_path", "node_modules/a/.git/config": "unsafe_path"}
	if runtime.GOOS != "windows" {
		outside := filepath.Join(t.TempDir(), "key")
		write(t, outside, "secret", 0o600)
		for link, target := range map[string]string{"link.log": outside, "secrets": filepath.Dir(outside)} {
			if err := os.Symlink(target, filepath.Join(repo, link)); err != nil {
				t.Fatal(err)
			}
		}
		write(t, filepath.Join(repo, ".git", "info", "exclude"), "/secrets\n", 0o644)
		refused["link.log"] = "unsafe_path"
		refused["secrets/key"] = "ignore_check_failed"
	}
	id := 10
	for path, code := range refused {
		id++
		if errObj := p.errorOf(id, "files.readIgnored", map[string]any{"checkout": repo, "path": path, "offset": 0, "length": 6}); errObj["code"] != code {
			t.Errorf("reading %q: error = %v, want %s", path, errObj, code)
		}
	}
}

func TestCloneUsesTheUsersSSHCommandAndNotThatOfTheFolderTheBridgeStartedIn(t *testing.T) {
	folder, dir := gitRepo(t), t.TempDir()
	users, folders := filepath.Join(dir, "users"), filepath.Join(dir, "folders")
	touch := func(path string) string { return "touch '" + filepath.ToSlash(path) + "' #" }
	global := filepath.Join(dir, "gitconfig")
	write(t, global, "", 0o644)
	git(t, folder, "config", "--file", global, "core.sshCommand", touch(users))
	git(t, folder, "config", "core.sshCommand", touch(folders))
	t.Chdir(folder)
	peer := startBridgeOn(t, protocol.Machine{Environ: append(os.Environ(), "GIT_CONFIG_GLOBAL="+global)})
	peer.call(1, "clone.run", map[string]any{"clone": "c1", "url": "git@fixture.test:app", "path": filepath.Join(dir, "app")})
	if _, err := os.Stat(folders); err == nil {
		t.Error("the clone ran the ssh command of the folder the bridge started in")
	}
	if _, err := os.Stat(users); err != nil {
		t.Error("the clone did not run the user's ssh command")
	}
}
