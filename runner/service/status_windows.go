//go:build windows

package service

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func listeningPorts() []int32 {
	ports := make([]int32, 0)
	for _, protocol := range []string{"tcp", "tcpv6"} {
		command, err := systemToolCommand("netstat.exe", "-ano", "-p", protocol)
		if err != nil {
			continue
		}
		output, err := command.Output()
		if err != nil {
			continue
		}
		ports = append(ports, parseWindowsListeningPorts(string(output))...)
	}
	slices.Sort(ports)
	return withoutPort(slices.Compact(ports), healthPort())
}

func systemToolCommand(name string, args ...string) (*exec.Cmd, error) {
	directory, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	command := exec.Command(filepath.Join(directory, name), args...)
	command.Env = windowsSystemEnvironment(directory)
	return command, nil
}

func windowsSystemEnvironment(directory string) []string {
	systemRoot := filepath.Dir(directory)
	return []string{
		"ComSpec=" + filepath.Join(directory, "cmd.exe"),
		"PATH=" + directory,
		"SystemDrive=" + filepath.VolumeName(directory),
		"SystemRoot=" + systemRoot,
		"WINDIR=" + systemRoot,
	}
}

func parseWindowsListeningPorts(raw string) []int32 {
	ports := make([]int32, 0)
	for line := range strings.SplitSeq(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 || !strings.EqualFold(fields[0], "TCP") {
			continue
		}
		localPort, localOK := portFromWindowsAddress(fields[1])
		remotePort, remoteOK := portFromWindowsAddress(fields[2])
		if !localOK || localPort == 0 || !remoteOK || remotePort != 0 {
			continue
		}
		ports = append(ports, localPort)
	}
	return ports
}

func portFromWindowsAddress(address string) (int32, bool) {
	colon := strings.LastIndexByte(address, ':')
	if colon < 0 || colon == len(address)-1 {
		return 0, false
	}
	port, err := strconv.ParseUint(address[colon+1:], 10, 16)
	if err != nil {
		return 0, false
	}
	return int32(port), true
}

func osName() string {
	info := windows.RtlGetVersion()
	if info == nil {
		return "Windows"
	}
	product := "Windows"
	if info.ProductType == 3 {
		product = "Windows Server"
	}
	return fmt.Sprintf("%s %d.%d build %d", product, info.MajorVersion, info.MinorVersion, info.BuildNumber)
}

func kernelVersion() string {
	major, minor, build := windows.RtlGetNtVersionNumbers()
	return fmt.Sprintf("%d.%d.%d", major, minor, build)
}

func cpuCount() int32 {
	return int32(runtime.NumCPU())
}

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

var globalMemoryStatusEx = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")

func memoryTotal() int64 {
	var status memoryStatusEx
	status.Length = uint32(unsafe.Sizeof(status))
	result, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&status)))
	if result == 0 {
		return 0
	}
	return int64(status.TotalPhys)
}

func diskUsage(path string) (int64, int64) {
	directory, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, 0
	}
	var available, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(directory, &available, &total, &totalFree); err != nil {
		return 0, 0
	}
	if total < available {
		available = total
	}
	return int64(total - available), int64(total)
}
