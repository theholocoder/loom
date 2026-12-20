package protocol

import (
	"bytes"
	"fmt"
	"unicode/utf8"
)

const maxPage = 1 << 20

type readPageResult struct {
	HTML string `json:"html"`
}

func readPage(params localFileParams) (*readPageResult, *Error) {
	data, failure := readLocalFile(params, maxPage)
	if failure != nil {
		return nil, failure
	}
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(data) {
		return nil, &Error{Code: "not_text", Message: fmt.Sprintf("%s is not UTF-8 text", params.Path)}
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, &Error{Code: "empty", Message: fmt.Sprintf("%s is empty", params.Path)}
	}
	return &readPageResult{HTML: string(data)}, nil
}
