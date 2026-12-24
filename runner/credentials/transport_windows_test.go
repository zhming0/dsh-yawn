//go:build windows

package credentials

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
	"github.com/zhming0/dsh-yawn/runner/service"
)

func TestWindowsSocketTransport(t *testing.T) {
	directory, err := os.MkdirTemp("", "dshc")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(directory) }()
	s := service.New("box")
	_, err = s.SetGitCredentials(context.Background(), connect.NewRequest(&v1.SetGitCredentialsRequest{
		Credentials: []*v1.GitCredential{{Host: "https://example.com/repo", Username: "u", Password: "secret"}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(directory, "c.sock")
	listener, err := Serve(path, s)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	var output bytes.Buffer
	if err := Helper(path, "get", strings.NewReader("protocol=https\nhost=example.com\n\n"), &output); err != nil {
		t.Fatal(err)
	}
	if output.String() != "username=u\npassword=secret\n\n" {
		t.Fatalf("output = %q", output.String())
	}
}
