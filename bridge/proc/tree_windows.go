package proc

import (
	"errors"
	"time"
)

var ErrUnsupported = errors.New("stopping a process tree is not supported on Windows")

func StopTree(int, time.Duration) error {
	return ErrUnsupported
}
