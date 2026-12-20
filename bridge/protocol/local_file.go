package protocol

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
)

type localFileParams struct {
	Path  string   `json:"path"`
	Roots []string `json:"roots"`
}

func readLocalFile(params localFileParams, limit int) ([]byte, *Error) {
	if params.Path == "" || len(params.Roots) == 0 {
		return nil, &Error{Code: "bad_params", Message: "reading a local file needs a path and roots"}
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
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil {
		return nil, &Error{Code: "read_failed", Message: err.Error()}
	}
	if len(data) > limit {
		return nil, &Error{Code: "too_big", Message: fmt.Sprintf("%s is over %d MB", params.Path, limit>>20)}
	}
	return data, nil
}

func outside(path string) *Error {
	return &Error{Code: "outside", Message: fmt.Sprintf("%s is outside the folders Loom reads from", path)}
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
