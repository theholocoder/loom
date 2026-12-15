package protocol

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRemoveWaitsForAFileAnotherProcessHoldsOpen(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "worktree")
	if err := os.MkdirAll(filepath.Join(dir, "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	held, err := os.Create(filepath.Join(dir, "node_modules", "index.js"))
	if err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(300*time.Millisecond, func() { held.Close() })

	if _, failed := removePath(removeParams{Path: dir}); failed != nil {
		t.Fatalf("files.remove: %s", failed.Message)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("%s is still there", dir)
	}
}
