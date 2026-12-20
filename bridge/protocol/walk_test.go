package protocol_test

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestWalkListsShallowFilesFirstWithoutDependenciesUpToItsLimit(t *testing.T) {
	dir := t.TempDir()
	for _, file := range []string{"a/deep/notes.md", "a/todo.md", "node_modules/left-pad/index.js", ".git/HEAD", "z.txt"} {
		path := filepath.Join(dir, filepath.FromSlash(file))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	p := startBridge(t)

	all := p.call(1, "files.walk", map[string]any{"path": dir, "limit": 100})["files"]
	limited := p.call(2, "files.walk", map[string]any{"path": dir, "limit": 2})["files"]

	if fmt.Sprint(all) != "[z.txt a/todo.md a/deep/notes.md]" {
		t.Errorf("files.walk = %v", all)
	}
	if fmt.Sprint(limited) != "[z.txt a/todo.md]" {
		t.Errorf("files.walk limited to 2 = %v", limited)
	}
}
