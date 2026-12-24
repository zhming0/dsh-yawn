//go:build windows

package service

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveExecutableUsesPATHEXT(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "tool.cmd")
	if err := os.WriteFile(path, []byte("@echo off\r\n"), 0644); err != nil {
		t.Fatal(err)
	}
	resolved, err := resolveExecutable("tool", []string{"PATH=" + directory, "PATHEXT=.CMD"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.EqualFold(resolved, path) {
		t.Fatalf("resolved = %q, want %q", resolved, path)
	}
}

func TestResolveExecutableUsesMixedCaseEnvironmentOverrides(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "tool.cmd")
	if err := os.WriteFile(path, []byte("@echo off\r\n"), 0644); err != nil {
		t.Fatal(err)
	}
	resolved, err := resolveExecutable("tool", []string{"Path=" + directory, "PathExt=.CMD"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.EqualFold(resolved, path) {
		t.Fatalf("resolved = %q, want %q", resolved, path)
	}
}

func TestResolveExecutableTriesPATHEXTForDottedNames(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "python3.12.exe")
	if err := os.WriteFile(path, []byte("MZ"), 0644); err != nil {
		t.Fatal(err)
	}
	resolved, err := resolveExecutable("python3.12", []string{"PATH=" + directory, "PATHEXT=.EXE"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.EqualFold(resolved, path) {
		t.Fatalf("resolved = %q, want %q", resolved, path)
	}
}

func TestWindowsEnvironmentOverridesMixedCase(t *testing.T) {
	s := New("box")
	environment := s.environment(map[string]string{"Path": `C:\custom`, "PathExt": ".CMD"})
	if got := envValue(environment, "PATH"); got != `C:\custom` {
		t.Fatalf("PATH = %q", got)
	}
	if got := envValue(environment, "PATHEXT"); got != ".CMD" {
		t.Fatalf("PATHEXT = %q", got)
	}
	pathEntries := 0
	for _, entry := range environment {
		name, _, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(name, "PATH") {
			pathEntries++
		}
	}
	if pathEntries != 1 {
		t.Fatalf("environment has %d PATH entries, want 1", pathEntries)
	}
}

func TestSetupHookCommandResolvesPowerShellHook(t *testing.T) {
	workspace := t.TempDir()
	hook := filepath.Join(workspace, ".agents", "setup.ps1")
	if err := os.MkdirAll(filepath.Dir(hook), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hook, []byte("Write-Output 'ok'\n"), 0644); err != nil {
		t.Fatal(err)
	}
	argv, ok := setupHookCommand(workspace)
	if !ok {
		t.Fatal("PowerShell setup hook was not recognized")
	}
	if argv[0] != "powershell.exe" || argv[len(argv)-1] != hook {
		t.Fatalf("argv = %q", argv)
	}
}

func TestCredentialHelperCommandUsesAbsoluteExecutable(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	command := credentialHelperCommand()
	if command != credentialHelperCommandFor(executable) {
		t.Fatalf("credential helper = %q, want %q", command, credentialHelperCommandFor(executable))
	}
	if !strings.HasPrefix(command, "!'") {
		t.Fatalf("credential helper path is not single-quoted: %q", command)
	}
}

func TestCredentialHelperCommandQuotesDollarAndApostrophe(t *testing.T) {
	command := credentialHelperCommandFor(`C:\$Tools\it's\dsh-yawn-runner.exe`)
	want := `!'C:/$Tools/it'\''s/dsh-yawn-runner.exe' git-credential`
	if command != want {
		t.Fatalf("command = %q, want %q", command, want)
	}
}
