//go:build windows

package service

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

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
