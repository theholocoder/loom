package protocol_test

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const png = "\x89PNG\r\n\x1a\n and the rest"

func TestReadsAnImageInTheFoldersItMay(t *testing.T) {
	workingCopy, temp := t.TempDir(), t.TempDir()
	write(t, filepath.Join(workingCopy, "docs", "shot.txt"), png, 0o644)
	write(t, filepath.Join(workingCopy, "logo.svg"), "<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>", 0o644)
	write(t, filepath.Join(temp, "shot.gif"), "GIF89a…", 0o644)
	p := startBridge(t)

	for i, c := range []struct{ path, mimeType string }{
		{"docs/shot.txt", "image/png"},
		{filepath.Join(workingCopy, "docs", "shot.txt"), "image/png"},
		{"logo.svg", "image/svg+xml"},
		{filepath.Join(temp, "shot.gif"), "image/gif"},
	} {
		result := p.call(i+1, "files.readImage", map[string]any{"path": c.path, "roots": []string{workingCopy, temp}})
		if result["mimeType"] != c.mimeType {
			t.Errorf("%s: mimeType = %v, want %s", c.path, result["mimeType"], c.mimeType)
		}
		if i == 0 && result["data"] != base64.StdEncoding.EncodeToString([]byte(png)) {
			t.Errorf("data = %v", result["data"])
		}
	}
}

func TestRefusesToReadWhatIsNoImageOrElsewhere(t *testing.T) {
	workingCopy, elsewhere := t.TempDir(), t.TempDir()
	write(t, filepath.Join(elsewhere, "secret.png"), png, 0o644)
	write(t, filepath.Join(workingCopy, "notes.png"), "# Notes", 0o644)
	write(t, filepath.Join(workingCopy, "big.png"), png+strings.Repeat("x", 10<<20), 0o644)
	if err := os.Mkdir(filepath.Join(workingCopy, "folder.png"), 0o755); err != nil {
		t.Fatal(err)
	}
	refused := map[string]string{
		filepath.Join(elsewhere, "secret.png"):                      "outside",
		filepath.Join("..", filepath.Base(elsewhere), "secret.png"): "outside",
		"notes.png":  "not_an_image",
		"big.png":    "too_big",
		"folder.png": "not_a_file",
		"none.png":   "read_failed",
	}
	if err := os.Symlink(filepath.Join(elsewhere, "secret.png"), filepath.Join(workingCopy, "link.png")); err == nil {
		refused["link.png"] = "outside"
	}
	if runtime.GOOS == "windows" {
		for _, share := range []string{`\\loom-test.invalid\share\a.png`, `\\?\UNC\loom-test.invalid\share\a.png`, `\??\UNC\loom-test.invalid\share\a.png`, "//loom-test.invalid/share/a.png"} {
			refused[share] = "outside"
		}
	}
	p := startBridge(t)

	id := 0
	for path, code := range refused {
		id++
		failure := p.errorOf(id, "files.readImage", map[string]any{"path": path, "roots": []string{workingCopy}})
		if failure["code"] != code {
			t.Errorf("%s: %v, want %s", path, failure, code)
		}
	}
}

func TestKeepsAnImageUnderItsHashWhereTheAgentCantOverwriteIt(t *testing.T) {
	workingCopy, folder := t.TempDir(), filepath.Join(t.TempDir(), "attachments", "7")
	shot := filepath.Join(workingCopy, "shots", "home.png")
	write(t, shot, png, 0o644)
	p := startBridge(t)

	first := p.call(1, "files.keepImage", map[string]any{"path": "shots/home.png", "roots": []string{workingCopy}, "folder": folder})
	write(t, shot, png+" taken again", 0o644)
	second := p.call(2, "files.keepImage", map[string]any{"path": shot, "roots": []string{workingCopy}, "folder": folder})

	for i, c := range []struct {
		kept    map[string]any
		content string
	}{{first, png}, {second, png + " taken again"}} {
		if c.kept["name"] != "home.png" || c.kept["mimeType"] != "image/png" || c.kept["size"] != float64(len(c.content)) {
			t.Errorf("%d: kept %v", i, c.kept)
		}
		got, err := os.ReadFile(filepath.Join(folder, c.kept["hash"].(string), "home.png"))
		if err != nil || string(got) != c.content {
			t.Errorf("%d: copy = %q, %v", i, got, err)
		}
	}
	if first["hash"] == second["hash"] {
		t.Errorf("both kept as %v", first["hash"])
	}
}

func TestRefusesToKeepWhatItWouldntRead(t *testing.T) {
	workingCopy, elsewhere, folder := t.TempDir(), t.TempDir(), t.TempDir()
	write(t, filepath.Join(elsewhere, "secret.png"), png, 0o644)
	write(t, filepath.Join(workingCopy, "notes.png"), "# Notes", 0o644)
	p := startBridge(t)

	id := 0
	for path, code := range map[string]string{filepath.Join(elsewhere, "secret.png"): "outside", "notes.png": "not_an_image", "none.png": "read_failed"} {
		id++
		failure := p.errorOf(id, "files.keepImage", map[string]any{"path": path, "roots": []string{workingCopy}, "folder": folder})
		if failure["code"] != code {
			t.Errorf("%s: %v, want %s", path, failure, code)
		}
	}
	if kept, _ := os.ReadDir(folder); len(kept) > 0 {
		t.Errorf("kept %v", kept)
	}
}
