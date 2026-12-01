//go:build !windows

package proc

import (
	"fmt"
	"syscall"
	"time"
)

func StopTree(pid int, grace time.Duration) error {
	tree, err := processTree(pid)
	if err != nil {
		return err
	}
	signal(tree, syscall.SIGTERM)
	if waitGone(tree, time.Now().Add(grace)) {
		return nil
	}
	signal(tree, syscall.SIGKILL)
	if !waitGone(tree, time.Now().Add(time.Second)) {
		return fmt.Errorf("process %d is still running", pid)
	}
	return nil
}

func signal(pids []int, sig syscall.Signal) {
	for _, pid := range pids {
		_ = syscall.Kill(pid, sig)
	}
}

func waitGone(pids []int, deadline time.Time) bool {
	for {
		left := false
		for _, pid := range pids {
			if running(pid) {
				left = true
				break
			}
		}
		if !left {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func processTree(pid int) ([]int, error) {
	parents, err := parents()
	if err != nil {
		return nil, err
	}
	children := map[int][]int{}
	for child, parent := range parents {
		children[parent] = append(children[parent], child)
	}
	tree := []int{pid}
	for next := 0; next < len(tree); next++ {
		tree = append(tree, children[tree[next]]...)
	}
	return tree, nil
}
