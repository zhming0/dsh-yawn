package credentials

import (
	"context"
	"fmt"
	"io"
	"net"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
	"github.com/zhming0/dsh-yawn/runner/service"
)

func TestHandleOverPipe(t *testing.T) {
	s := service.New("box")
	_, err := s.SetGitCredentials(context.Background(), connect.NewRequest(&v1.SetGitCredentialsRequest{Credentials: []*v1.GitCredential{{Host: "https://example.com/repo", Username: "u", Password: "secret"}}}))
	if err != nil {
		t.Fatal(err)
	}
	server, client := net.Pipe()
	defer func() { _ = server.Close() }()
	go handle(server, s)
	if _, err := fmt.Fprintln(client, "action=get"); err != nil {
		t.Fatal(err)
	}
	if _, err := fmt.Fprintln(client, "host=example.com"); err != nil {
		t.Fatal(err)
	}
	if _, err := fmt.Fprintln(client); err != nil {
		t.Fatal(err)
	}
	output, err := io.ReadAll(client)
	if err != nil {
		t.Fatal(err)
	}
	if string(output) != "username=u\npassword=secret\n\n" {
		t.Fatalf("output = %q", string(output))
	}
}
