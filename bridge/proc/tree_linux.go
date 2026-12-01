package proc

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func StatFields(pid int) []string {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return nil
	}
	text := string(raw)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return nil
	}
	return strings.Fields(text[end+1:])
}

func Parent(pid int) int {
	fields := StatFields(pid)
	if len(fields) < 2 {
		return 0
	}
	parent, _ := strconv.Atoi(fields[1])
	return parent
}

func parents() (map[int]int, error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	parents := map[int]int{}
	for _, entry := range entries {
		child, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		if parent := Parent(child); parent > 0 {
			parents[child] = parent
		}
	}
	return parents, nil
}

func running(pid int) bool {
	fields := StatFields(pid)
	return len(fields) > 0 && fields[0] != "Z" && fields[0] != "X"
}
