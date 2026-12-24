//go:build !linux && !darwin && !windows

package service

import "testing"

func TestNonLinuxStatusReportsUnavailableFacts(t *testing.T) {
	if memoryTotal() != 0 {
		t.Errorf("memory total = %d, want unavailable", memoryTotal())
	}
	if ports := listeningPorts(); len(ports) != 0 {
		t.Errorf("listening ports = %v, want unavailable", ports)
	}
	if used, total := diskUsage(t.TempDir()); used != 0 || total != 0 {
		t.Errorf("disk usage = (%d, %d), want unavailable", used, total)
	}
}
