package protocol

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const maxImage = 10 << 20

type readImageResult struct {
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"`
}

type keepImageParams struct {
	localFileParams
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
	image, failure := readImage(params.localFileParams)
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

func readImage(params localFileParams) (*readImageResult, *Error) {
	data, failure := readLocalFile(params, maxImage)
	if failure != nil {
		return nil, failure
	}
	mimeType := imageType(data)
	if mimeType == "" {
		return nil, &Error{Code: "not_an_image", Message: fmt.Sprintf("%s is not an image", params.Path)}
	}
	return &readImageResult{MimeType: mimeType, Data: data}, nil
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
