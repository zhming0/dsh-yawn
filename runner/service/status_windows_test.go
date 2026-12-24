//go:build windows

package service

import (
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestParseWindowsListeningPorts(t *testing.T) {
	raw := `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       4
  TCP    127.0.0.1:5000         127.0.0.1:5001         ESTABLISHED     77
  TCP    [::]:443               [::]:0                 LISTENING       8
  TCP    192.168.1.2:5353       0.0.0.0:0              LISTENING       99
`
	got := parseWindowsListeningPorts(raw)
	want := []int32{80, 443, 5353}
	if len(got) != len(want) {
		t.Fatalf("ports = %v, want %v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("ports = %v, want %v", got, want)
		}
	}
}

func TestWindowsMachineFacts(t *testing.T) {
	if osName() == "" || kernelVersion() == "" || cpuCount() < 1 || memoryTotal() <= 0 {
		t.Fatalf("machine facts unavailable: os=%q kernel=%q cpu=%d memory=%d", osName(), kernelVersion(), cpuCount(), memoryTotal())
	}
	if used, total := diskUsage(t.TempDir()); total <= 0 || used < 0 || used > total {
		t.Fatalf("disk usage = (%d, %d), want 0 <= used <= total with total positive", used, total)
	}
}

func TestWindowsStatusIgnoresPathExecutablesAndSecrets(t *testing.T) {
	fakeDirectory := t.TempDir()
	if err := os.WriteFile(filepath.Join(fakeDirectory, "netstat.exe"), []byte("not an executable"), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fakeDirectory)
	t.Setenv("DSH_YAWN_REGISTRATION_TOKEN", "secret-token")
	command, err := systemToolCommand("netstat.exe", "-ano", "-p", "tcp")
	if err != nil {
		t.Fatal(err)
	}
	systemDirectory, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal(err)
	}
	if command.Path != filepath.Join(systemDirectory, "netstat.exe") {
		t.Fatalf("path = %q, want %q", command.Path, filepath.Join(systemDirectory, "netstat.exe"))
	}
	for _, entry := range command.Env {
		if strings.Contains(entry, "secret-token") || strings.Contains(entry, fakeDirectory) {
			t.Fatalf("utility environment inherited unsafe value: %q", entry)
		}
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	port := int32(listener.Addr().(*net.TCPAddr).Port)
	if ports := listeningPorts(); !slices.Contains(ports, port) {
		t.Fatalf("listeningPorts = %v, want temporary listener port %d", ports, port)
	}
}
