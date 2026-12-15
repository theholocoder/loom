//go:build !windows

package protocol

func isBusy(error) bool { return false }
