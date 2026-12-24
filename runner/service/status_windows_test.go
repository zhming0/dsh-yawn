//go:build windows

package service

import (
	"testing"
)

func TestWindowsMachineFacts(t *testing.T) {
	if osName() == "" || kernelVersion() == "" || cpuCount() < 1 || memoryTotal() <= 0 {
		t.Fatalf("machine facts unavailable: os=%q kernel=%q cpu=%d memory=%d", osName(), kernelVersion(), cpuCount(), memoryTotal())
	}
	if used, total := diskUsage(t.TempDir()); total <= 0 || used < 0 || used > total {
		t.Fatalf("disk usage = (%d, %d), want 0 <= used <= total with total positive", used, total)
	}
}
