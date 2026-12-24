//go:build !linux && !darwin && !windows

package service

import "runtime"

// These fallbacks keep non-Linux builds compiling until the platform support
// lands. Unsupported machine facts report unavailable.
func listeningPorts() []int32 { return nil }

func osName() string { return "" }

func kernelVersion() string { return "" }

func cpuCount() int32 { return int32(runtime.NumCPU()) }

func memoryTotal() int64 { return 0 }

func diskUsage(string) (int64, int64) { return 0, 0 }
