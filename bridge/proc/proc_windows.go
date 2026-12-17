package proc

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func Isolate(cmd *exec.Cmd) {
	cmd.Cancel = func() error { return Kill(cmd) }
}

// Kill kills cmd's process tree. Short-lived commands have no Job Object (see
// Group), so it walks the tree with taskkill: tools installed through npm
// are .cmd shims, so killing only the process would leave its node child
// running.
func Kill(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return nil
	}
	if err := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run(); err != nil {
		return cmd.Process.Kill()
	}
	return nil
}

func Detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP}
}

// A Group is a long-lived command in its own Job Object, with every process
// it starts: an agent and its tools. The job kills them all when its last
// handle closes, which the bridge holds, so they go even if the bridge
// crashes.
type Group struct {
	cmd *exec.Cmd

	mu sync.Mutex
	// job is zero once Wait has closed it, or when the command could not be
	// put in one, in which case Stop falls back to Kill until it has exited.
	job windows.Handle
	// done is set once the command has exited. Its PID may be reused by an
	// unrelated process from then on, so Stop must not kill by PID.
	done bool
}

var killTree = Kill

// Start starts cmd as a new Group. It starts cmd suspended and only resumes
// it once it is in its Job Object, so nothing it starts escapes the job.
// grace is unused: Windows has no SIGTERM, so Stop ends the job at once.
func Start(cmd *exec.Cmd, grace time.Duration) (*Group, error) {
	job, jobErr := newJob()
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_SUSPENDED
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = waitDelay
	}
	if err := cmd.Start(); err != nil {
		if jobErr == nil {
			_ = windows.CloseHandle(job)
		}
		return nil, err
	}
	pid := uint32(cmd.Process.Pid)
	if jobErr == nil {
		if err := assign(job, pid); err != nil {
			// Deliberate fallback: run without a job rather than fail the
			// command. Stop then walks the tree with taskkill, which is
			// weaker (nothing kills the tree if the bridge crashes), so say
			// so in the bridge's log.
			fmt.Fprintf(os.Stderr, "loom-bridge: could not put %s in a Job Object, running without one: %v\n", cmd.Path, err)
			_ = windows.CloseHandle(job)
			job = 0
		}
	} else {
		job = 0
	}
	if err := resume(pid); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		if job != 0 {
			_ = windows.CloseHandle(job)
		}
		return nil, fmt.Errorf("resuming %s: %w", cmd.Path, err)
	}
	return &Group{cmd: cmd, job: job}, nil
}

func (g *Group) Stop() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.done {
		return
	}
	if g.job != 0 {
		_ = windows.TerminateJobObject(g.job, 1)
		return
	}
	_ = killTree(g.cmd)
}

func (g *Group) Wait() error {
	err := g.cmd.Wait()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.done = true
	if g.job != 0 {
		_ = windows.TerminateJobObject(g.job, 1)
		drain(g.job, jobDrainTimeout)
		_ = windows.CloseHandle(g.job)
		g.job = 0
	}
	return err
}

// TerminateJobObject returns before its processes are gone, and a dying one
// still holds its working directory open, so removing it would fail.
const jobDrainTimeout = 5 * time.Second

type jobAccounting struct {
	TotalUserTime             int64
	TotalKernelTime           int64
	ThisPeriodTotalUserTime   int64
	ThisPeriodTotalKernelTime int64
	TotalPageFaultCount       uint32
	TotalProcesses            uint32
	ActiveProcesses           uint32
	TotalTerminatedProcesses  uint32
}

func drain(job windows.Handle, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		var info jobAccounting
		if err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil); err != nil || info.ActiveProcesses == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func newJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func assign(job windows.Handle, pid uint32) error {
	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(process)
	return windows.AssignProcessToJobObject(job, process)
}

func resume(pid uint32) error {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snapshot)
	entry := windows.ThreadEntry32{Size: uint32(unsafe.Sizeof(windows.ThreadEntry32{}))}
	for err = windows.Thread32First(snapshot, &entry); err == nil; err = windows.Thread32Next(snapshot, &entry) {
		if entry.OwnerProcessID != pid {
			continue
		}
		thread, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME, false, entry.ThreadID)
		if err != nil {
			return err
		}
		_, err = windows.ResumeThread(thread)
		_ = windows.CloseHandle(thread)
		return err
	}
	return errors.New("its thread was not found")
}
