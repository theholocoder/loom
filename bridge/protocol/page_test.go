package protocol_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadsAPageInTheFoldersItMay(t *testing.T) {
	workingCopy, temp := t.TempDir(), t.TempDir()
	biggest := strings.Repeat("x", 1<<20)
	write(t, filepath.Join(workingCopy, "docs", "sales.html"), "<h1>Q3 é</h1>", 0o644)
	write(t, filepath.Join(workingCopy, "marked.html"), "\xef\xbb\xbf<p>Q3", 0o644)
	write(t, filepath.Join(temp, "big.html"), biggest, 0o644)
	p := startBridge(t)

	for i, c := range []struct{ path, html string }{
		{"docs/sales.html", "<h1>Q3 é</h1>"},
		{filepath.Join(workingCopy, "docs", "sales.html"), "<h1>Q3 é</h1>"},
		{"marked.html", "<p>Q3"},
		{filepath.Join(temp, "big.html"), biggest},
	} {
		result := p.call(i+1, "files.readPage", map[string]any{"path": c.path, "roots": []string{workingCopy, temp}})
		if result["html"] != c.html {
			t.Errorf("%s: read something else", c.path)
		}
	}
}

func TestRefusesToReadAPageItCantShowOrElsewhere(t *testing.T) {
	workingCopy, elsewhere := t.TempDir(), t.TempDir()
	secret := filepath.Join(elsewhere, "secret.html")
	write(t, secret, "<p>secret", 0o644)
	write(t, filepath.Join(workingCopy, "big.html"), strings.Repeat("x", 1<<20+1), 0o644)
	write(t, filepath.Join(workingCopy, "binary.html"), png, 0o644)
	write(t, filepath.Join(workingCopy, "empty.html"), "\n", 0o644)
	if err := os.Mkdir(filepath.Join(workingCopy, "folder.html"), 0o755); err != nil {
		t.Fatal(err)
	}
	refused := map[string]string{
		secret: "outside",
		filepath.Join("..", filepath.Base(elsewhere), "secret.html"): "outside",
		"big.html":    "too_big",
		"binary.html": "not_text",
		"empty.html":  "empty",
		"folder.html": "not_a_file",
		"none.html":   "read_failed",
	}
	if err := os.Symlink(secret, filepath.Join(workingCopy, "link.html")); err == nil {
		refused["link.html"] = "outside"
	}
	p := startBridge(t)

	id := 0
	for path, code := range refused {
		id++
		failure := p.errorOf(id, "files.readPage", map[string]any{"path": path, "roots": []string{workingCopy}})
		if failure["code"] != code {
			t.Errorf("%s: %v, want %s", path, failure, code)
		}
	}
}
