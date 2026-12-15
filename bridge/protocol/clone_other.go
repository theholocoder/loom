//go:build !linux

package protocol

import "os"

func clone(dst, src *os.File) bool {
	return false
}
