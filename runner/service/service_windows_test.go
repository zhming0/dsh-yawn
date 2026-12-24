//go:build windows

package service

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
)

func TestExecRunsWindowsCommand(t *testing.T) {
	client := newRunnerClient(t)
	stream, err := client.Exec(context.Background(), connect.NewRequest(&v1.ExecRequest{
		Argv: []string{"cmd.exe", "/d", "/c", "echo hello"},
		Cwd:  t.TempDir(),
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var stdout strings.Builder
	var exitCode int32
	exited := false
	for stream.Receive() {
		if chunk := stream.Msg().GetStdout(); chunk != nil {
			stdout.Write(chunk)
		}
		if exitedMessage := stream.Msg().GetExited(); exitedMessage != nil {
			exitCode = exitedMessage.GetExitCode()
			exited = true
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	if !exited {
		t.Fatal("exec stream ended without an exit status")
	}
	if exitCode != 0 || strings.TrimSpace(stdout.String()) != "hello" {
		t.Fatalf("exit = %d, stdout = %q", exitCode, stdout.String())
	}
}

func TestWindowsVersionOfSymlinkIgnoresTargetIdentity(t *testing.T) {
	directory := t.TempDir()
	target := filepath.Join(directory, "target.txt")
	if err := os.WriteFile(target, []byte("one"), 0644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(directory, "link.txt")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	before, err := os.Lstat(link)
	if err != nil {
		t.Fatal(err)
	}
	first := version(link, before)
	replacement := filepath.Join(directory, "replacement.txt")
	if err := os.WriteFile(replacement, []byte("two"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, target); err != nil {
		t.Fatal(err)
	}
	after, err := os.Lstat(link)
	if err != nil {
		t.Fatal(err)
	}
	if second := version(link, after); second != first {
		t.Fatalf("symlink version changed from %q to %q when only its target changed", first, second)
	}
}
