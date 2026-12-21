//go:build darwin

package service

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDarwinMachineFacts(t *testing.T) {
	if got := osName(); got == "" {
		t.Error("osName is empty")
	}
	if got := kernelVersion(); got == "" {
		t.Error("kernelVersion is empty")
	}
	if got := cpuCount(); got < 1 {
		t.Errorf("cpuCount = %d, want at least one", got)
	}
	if got := memoryTotal(); got <= 0 {
		t.Errorf("memoryTotal = %d, want a positive byte count", got)
	}
	if _, total := diskUsage(t.TempDir()); total <= 0 {
		t.Errorf("diskUsage total = %d, want a positive byte count", total)
	}
}

func TestDarwinStatusIgnoresPathExecutables(t *testing.T) {
	directory := t.TempDir()
	marker := filepath.Join(directory, "invoked")
	for _, name := range []string{"netstat", "sw_vers"} {
		path := filepath.Join(directory, name)
		script := "#!/bin/sh\nprintf invoked > " + marker + "\nexit 1\n"
		if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", directory)
	_ = listeningPorts()
	_ = osName()
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("status invoked an executable from PATH")
	}
}
