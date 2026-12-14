package protocol

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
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

type keepImageParams struct {
	readImageParams
	Folder string `json:"folder"`
}

type keptImage struct {
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int    `json:"size"`
	Hash     string `json:"hash"`
}

// keepImage copies an image it would read into folder, at <hash>/<name>, so
// what the agent writes to the same path later is another copy.
func keepImage(params keepImageParams) (*keptImage, *Error) {
	if params.Folder == "" {
		return nil, &Error{Code: "bad_params", Message: "files.keepImage needs a folder"}
	}
	image, failure := readImage(params.readImageParams)
	if failure != nil {
		return nil, failure
	}
	sum := sha256.Sum256(image.Data)
	kept := &keptImage{Name: imageName(params.Path), MimeType: image.MimeType, Size: len(image.Data), Hash: hex.EncodeToString(sum[:])}
	path := filepath.Join(filepath.FromSlash(params.Folder), kept.Hash, kept.Name)
	if _, err := os.Stat(path); err == nil {
		return kept, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	partial, err := os.CreateTemp(filepath.Dir(path), ".partial-*")
	if err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	defer os.Remove(partial.Name())
	_, err = partial.Write(image.Data)
	if closeErr := partial.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(partial.Name(), path)
	}
	if err != nil {
		return nil, &Error{Code: "write_failed", Message: err.Error()}
	}
	return kept, nil
}

func imageName(path string) string {
	name := strings.Map(func(r rune) rune {
		if r < 0x20 || strings.ContainsRune(`<>:"|?*\/`, r) {
			return '_'
		}
		return r
	}, filepath.Base(filepath.FromSlash(path)))
	name = strings.TrimSpace(strings.TrimLeft(name, "."))
	if name == "" {
		return "image"
	}
	return name
}

func readImage(params readImageParams) (*readImageResult, *Error) {
	if params.Path == "" || len(params.Roots) == 0 {
		return nil, &Error{Code: "bad_params", Message: "files.readImage needs a path and roots"}
	}
	path := filepath.FromSlash(params.Path)
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.FromSlash(params.Roots[0]), path)
	}
	if onNetworkShare(path) && !slices.ContainsFunc(params.Roots, func(root string) bool { return contains(filepath.FromSlash(root), path) }) {
		return nil, outside(params.Path)
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if !withinAny(path, params.Roots) {
		return nil, outside(params.Path)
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
		return nil, &Error{Code: "too_big", Message: fmt.Sprintf("%s is over %d MB", params.Path, maxImage>>20)}
	}
	mimeType := imageType(data)
	if mimeType == "" {
		return nil, &Error{Code: "not_an_image", Message: fmt.Sprintf("%s is not an image", params.Path)}
	}
	return &readImageResult{MimeType: mimeType, Data: data}, nil
}

func outside(path string) *Error {
	return &Error{Code: "outside", Message: fmt.Sprintf("%s is outside the folders images are read from", path)}
}

func onNetworkShare(path string) bool {
	const driveLetter = len("C:")
	return len(filepath.VolumeName(path)) > driveLetter
}

func contains(folder, path string) bool {
	relative, err := filepath.Rel(folder, path)
	return err == nil && filepath.IsLocal(relative)
}

func withinAny(path string, roots []string) bool {
	for _, root := range roots {
		resolved, err := filepath.EvalSymlinks(filepath.FromSlash(root))
		if err != nil {
			continue
		}
		if contains(resolved, path) {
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
