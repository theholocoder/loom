package protocol

import (
	"os"
	"path"
	"path/filepath"
)

const maxWalkedFolders = 5_000

var skippedFolders = map[string]bool{
	".git":          true,
	".hg":           true,
	".svn":          true,
	".venv":         true,
	"venv":          true,
	"__pycache__":   true,
	"node_modules":  true,
	".cache":        true,
	".gradle":       true,
	".next":         true,
	".turbo":        true,
	".tox":          true,
	".mypy_cache":   true,
	".pytest_cache": true,
}

type walkParams struct {
	Path  string `json:"path"`
	Limit int    `json:"limit"`
}

type walkResult struct {
	Files []string `json:"files"`
}

func walkFiles(params walkParams) (*walkResult, *Error) {
	if params.Path == "" || params.Limit <= 0 {
		return nil, &Error{Code: "bad_params", Message: "files.walk needs a path and a limit"}
	}
	files := []string{}
	folders := []string{""}
	for walked := 0; walked < len(folders) && walked < maxWalkedFolders; walked++ {
		folder := folders[walked]
		entries, err := os.ReadDir(filepath.Join(params.Path, filepath.FromSlash(folder)))
		if err != nil {
			if folder == "" {
				return nil, &Error{Code: "list_failed", Message: err.Error()}
			}
			continue
		}
		for _, entry := range entries {
			name := path.Join(folder, entry.Name())
			if entry.IsDir() {
				if !skippedFolders[entry.Name()] {
					folders = append(folders, name)
				}
				continue
			}
			files = append(files, name)
			if len(files) == params.Limit {
				return &walkResult{Files: files}, nil
			}
		}
	}
	return &walkResult{Files: files}, nil
}
