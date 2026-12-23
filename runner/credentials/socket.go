package credentials

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"strings"

	"github.com/zhming0/dsh-yawn/runner/service"
)

func handle(connection net.Conn, s *service.Service) {
	defer func() { _ = connection.Close() }()
	fields := readFields(connection)
	if fields["action"] != "get" {
		return
	}
	if credential, ok := s.Credential(fields["host"]); ok {
		// The peer is a short-lived git credential helper; if it is gone
		// there is nothing left to report the write failure to.
		_, _ = fmt.Fprintf(connection, "username=%s\npassword=%s\n\n", credential.Username, credential.Password)
	}
}
func readFields(r io.Reader) map[string]string {
	fields := map[string]string{}
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			break
		}
		if key, value, ok := strings.Cut(line, "="); ok {
			fields[key] = value
		}
	}
	return fields
}
