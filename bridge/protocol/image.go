package protocol

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const maxImage = 10 << 20

type readImageParams struct {
	Path  string   `json:"path"`
	Roots []string `json:"roots"`
}

type readImageResult struct {
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"`
}

func readImage(params readImageParams) (*readImageResult, *Error) {
	if params.Path == "" || len(params.Roots) == 0 {
		return nil, &Error{Code: "bad_params", Message: "files.readImage needs a path and roots"}
	}
	path := filepath.FromSlash(params.Path)
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.FromSlash(params.Roots[0]), path)
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if !withinAny(path, params.Roots) {
		return nil, &Error{Code: "outside", Message: fmt.Sprintf("%s is outside the folders images are read from", params.Path)}
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if !info.Mode().IsRegular() {
		return nil, &Error{Code: "not_a_file", Message: fmt.Sprintf("%s is not a file", params.Path)}
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxImage+1))
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if len(data) > maxImage {
		return nil, &Error{Code: "too_big", Message: fmt.Sprintf("%s is over %d bytes", params.Path, maxImage)}
	}
	mimeType := imageType(data)
	if mimeType == "" {
		return nil, &Error{Code: "not_an_image", Message: fmt.Sprintf("%s is not an image", params.Path)}
	}
	return &readImageResult{MimeType: mimeType, Data: data}, nil
}

func withinAny(path string, roots []string) bool {
	for _, root := range roots {
		resolved, err := filepath.EvalSymlinks(filepath.FromSlash(root))
		if err != nil {
			continue
		}
		if relative, err := filepath.Rel(resolved, path); err == nil && filepath.IsLocal(relative) {
			return true
		}
	}
	return false
}

func imageType(data []byte) string {
	if detected := http.DetectContentType(data); strings.HasPrefix(detected, "image/") {
		return detected
	}
	start := bytes.TrimPrefix(data[:min(len(data), 1024)], []byte("\xef\xbb\xbf"))
	start = bytes.ToLower(bytes.TrimSpace(start))
	if bytes.HasPrefix(start, []byte("<svg")) || (bytes.HasPrefix(start, []byte("<?xml")) && bytes.Contains(start, []byte("<svg"))) {
		return "image/svg+xml"
	}
	return ""
}
