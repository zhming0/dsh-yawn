package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1"
	"github.com/zhming0/dsh-yawn/runner/gen/dsh/yawn/v1/yawnv1connect"
)

func TestExecEmptyStdinMeansIgnore(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix stdin device semantics")
	}
	client := newRunnerClient(t)

	exitCode := func(stdin []byte) int {
		stream, err := client.Exec(context.Background(), connect.NewRequest(&v1.ExecRequest{
			Argv:  []string{"/bin/bash", "-c", "test -p /dev/stdin"},
			Cwd:   t.TempDir(),
			Stdin: stdin,
		}))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = stream.Close() }()
		for stream.Receive() {
			if exited := stream.Msg().GetExited(); exited != nil {
				return int(exited.GetExitCode())
			}
		}
		t.Fatal("exec stream ended without an exit status")
		return -1
	}

	// Delivered bytes arrive over a pipe.
	if code := exitCode([]byte("data")); code != 0 {
		t.Fatalf("non-empty stdin: child saw a non-pipe stdin, exit = %d", code)
	}
	// Empty stdin is ignore: the child reads the null device, not an empty
	// pipe, so workdir-fallback tools like ripgrep behave.
	if code := exitCode(nil); code != 1 {
		t.Fatalf("empty stdin: child saw a pipe stdin, exit = %d", code)
	}
}

func TestExecKeepsOutputWrittenAfterTheCommandExits(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("test command uses a POSIX shell")
	}
	client := newRunnerClient(t)

	// The command exits at once but leaves a process behind that writes to the
	// stdout it inherited a moment later. Waiting for the command must not
	// close that pipe underneath the output.
	stream, err := client.Exec(context.Background(), connect.NewRequest(&v1.ExecRequest{
		Argv: []string{"/bin/sh", "-c", "sh -c 'sleep 0.1; printf late' & exit 0"},
		Cwd:  t.TempDir(),
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var stdout strings.Builder
	exited := false
	for stream.Receive() {
		if chunk := stream.Msg().GetStdout(); chunk != nil {
			stdout.Write(chunk)
		}
		if stream.Msg().GetExited() != nil {
			exited = true
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	if !exited {
		t.Fatal("exec stream ended without an exit status")
	}
	if got := stdout.String(); got != "late" {
		t.Fatalf("stdout = %q, want %q", got, "late")
	}
}

func TestExecKeepsFastOutput(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("test command uses cat")
	}
	client := newRunnerClient(t)
	directory := t.TempDir()
	small := filepath.Join(directory, "sentinel")
	writeFile(t, small, "media", 0644)

	// A command that prints a few bytes and exits immediately leaves its
	// output in the pipe. Losing that read looks like a successful command
	// with no output, which is how the Docker smoke test read an empty
	// artifacts sentinel.
	for attempt := 0; attempt < 500; attempt++ {
		if got := execOutput(t, client, directory, []string{"cat", small}); got != "media" {
			t.Fatalf("attempt %d: stdout = %q, want %q", attempt, got, "media")
		}
	}

	// Output that outruns the reader is the same race with a longer tail: the
	// pipe holds 64KiB, so a fast large write can exit with that much unread.
	large := strings.Repeat("abcdefghij", 20000)
	big := filepath.Join(directory, "big")
	writeFile(t, big, large, 0644)
	if got := execOutput(t, client, directory, []string{"cat", big}); got != large {
		t.Fatalf("large output read %d bytes, want %d", len(got), len(large))
	}
}

// execOutput runs one command to completion and returns the stdout it saw.
func execOutput(t *testing.T, client yawnv1connect.RunnerServiceClient, cwd string, argv []string) string {
	t.Helper()
	stream, err := client.Exec(context.Background(), connect.NewRequest(&v1.ExecRequest{
		Argv: argv,
		Cwd:  cwd,
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var stdout strings.Builder
	for stream.Receive() {
		if chunk := stream.Msg().GetStdout(); chunk != nil {
			stdout.Write(chunk)
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	return stdout.String()
}

// newRunnerClient serves one RunnerService handler over a real HTTP/2
// connection, the way the tunnel does, so tests exercise the RPC contract.
func newRunnerClient(t *testing.T) yawnv1connect.RunnerServiceClient {
	t.Helper()
	mux := http.NewServeMux()
	mux.Handle(yawnv1connect.NewRunnerServiceHandler(New("box")))
	server := httptest.NewUnstartedServer(mux)
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)
	return yawnv1connect.NewRunnerServiceClient(server.Client(), server.URL)
}

func writeFile(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
}

func TestWriteGuardsAndEditAmbiguity(t *testing.T) {
	s := New("box")
	p := filepath.Join(t.TempDir(), "file")
	w, err := s.WriteFile(context.Background(), connect.NewRequest(&v1.WriteFileRequest{Path: p, Content: []byte("one one"), Guard: &v1.WriteFileRequest_CreateIfAbsent{CreateIfAbsent: true}}))
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.WriteFile(context.Background(), connect.NewRequest(&v1.WriteFileRequest{Path: p, Content: []byte("bad"), Guard: &v1.WriteFileRequest_CreateIfAbsent{CreateIfAbsent: true}}))
	if connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("code = %v", connect.CodeOf(err))
	}
	_, err = s.EditFile(context.Background(), connect.NewRequest(&v1.EditFileRequest{Path: p, OldString: "one", NewString: "two", ExpectedVersion: w.Msg.Version}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("ambiguous code = %v", connect.CodeOf(err))
	}
	_, err = s.EditFile(context.Background(), connect.NewRequest(&v1.EditFileRequest{Path: p, OldString: "", NewString: "two"}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("empty edit code = %v", connect.CodeOf(err))
	}
	e, err := s.EditFile(context.Background(), connect.NewRequest(&v1.EditFileRequest{Path: p, OldString: "one", NewString: "two", ReplaceAll: true, ExpectedVersion: w.Msg.Version}))
	if err != nil {
		t.Fatal(err)
	}
	if string(e.Msg.After) != "two two" {
		t.Fatalf("after = %q", e.Msg.After)
	}
	_, err = s.WriteFile(context.Background(), connect.NewRequest(&v1.WriteFileRequest{Path: p, Content: []byte("bad"), Guard: &v1.WriteFileRequest_ExpectedVersion{ExpectedVersion: w.Msg.Version}}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("stale code = %v", connect.CodeOf(err))
	}
}

func TestDeleteFileGuardsAndMode(t *testing.T) {
	s := New("box")
	p := filepath.Join(t.TempDir(), "script")
	w, err := s.WriteFile(context.Background(), connect.NewRequest(&v1.WriteFileRequest{
		Path: p, Content: []byte("#!/bin/sh\n"), Mode: 0o755,
		Guard: &v1.WriteFileRequest_CreateIfAbsent{CreateIfAbsent: true},
	}))
	if err != nil {
		t.Fatal(err)
	}
	info, err := s.Stat(context.Background(), connect.NewRequest(&v1.StatRequest{Path: p, FollowSymlinks: true}))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Msg.Mode != 0o755 {
		t.Fatalf("mode = %o", info.Msg.Mode)
	}
	_, err = s.DeleteFile(context.Background(), connect.NewRequest(&v1.DeleteFileRequest{Path: p, ExpectedVersion: "stale"}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("stale code = %v", connect.CodeOf(err))
	}
	if _, err := s.DeleteFile(context.Background(), connect.NewRequest(&v1.DeleteFileRequest{Path: p, ExpectedVersion: w.Msg.Version})); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("file still exists: %v", err)
	}
	_, err = s.DeleteFile(context.Background(), connect.NewRequest(&v1.DeleteFileRequest{Path: p}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("missing code = %v", connect.CodeOf(err))
	}
	directory := t.TempDir()
	_, err = s.DeleteFile(context.Background(), connect.NewRequest(&v1.DeleteFileRequest{Path: directory}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("directory code = %v", connect.CodeOf(err))
	}
}

func TestReadFileRangeWindows(t *testing.T) {
	s := New("box")
	p := filepath.Join(t.TempDir(), "file")
	writeFile(t, p, "0123456789", 0644)
	read := func(offset, length int64) string {
		r, err := s.ReadFileRange(context.Background(), connect.NewRequest(&v1.ReadFileRangeRequest{Path: p, Offset: offset, Length: length}))
		if err != nil {
			t.Fatal(err)
		}
		return string(r.Msg.Content)
	}
	cases := []struct {
		offset, length int64
		want           string
	}{
		{0, 4, "0123"},
		{3, 4, "3456"},
		{7, 10, "789"}, // window crosses the end: shorter, not an error
		{10, 4, ""},    // offset at the end
		{12, 4, ""},    // offset past the end
		{2, 0, ""},
	}
	for _, c := range cases {
		if got := read(c.offset, c.length); got != c.want {
			t.Errorf("range(%d, %d) = %q, want %q", c.offset, c.length, got, c.want)
		}
	}
	_, err := s.ReadFileRange(context.Background(), connect.NewRequest(&v1.ReadFileRangeRequest{Path: p, Offset: -1, Length: 4}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("negative offset code = %v", connect.CodeOf(err))
	}
	_, err = s.ReadFileRange(context.Background(), connect.NewRequest(&v1.ReadFileRangeRequest{Path: p + ".missing", Offset: 0, Length: 4}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("missing file code = %v", connect.CodeOf(err))
	}
}

func TestSecretsReplaceAndSafeEnvironment(t *testing.T) {
	t.Setenv("PROVIDER_PRIVATE_TOKEN", "must-not-leak")
	s := New("box")
	_, _ = s.SetSecrets(context.Background(), connect.NewRequest(&v1.SetSecretsRequest{Secrets: map[string]string{"FIRST": "1"}}))
	_, _ = s.SetSecrets(context.Background(), connect.NewRequest(&v1.SetSecretsRequest{Secrets: map[string]string{"SECOND": "2"}}))
	env := s.environment(map[string]string{"SECOND": "override"})
	if envValue(env, "FIRST") != "" || envValue(env, "SECOND") != "override" || envValue(env, "PROVIDER_PRIVATE_TOKEN") != "" {
		t.Fatalf("unsafe environment: %v", env)
	}
}

func TestEnvironmentForwardsDockerHost(t *testing.T) {
	t.Setenv("DOCKER_HOST", "unix:///run/user/1000/docker.sock")
	t.Setenv("DOCKER_TLS_VERIFY", "1")
	env := New("box").environment(nil)
	if envValue(env, "DOCKER_HOST") != "unix:///run/user/1000/docker.sock" {
		t.Fatalf("DOCKER_HOST not forwarded: %v", env)
	}
	if envValue(env, "DOCKER_TLS_VERIFY") != "" {
		t.Fatalf("only DOCKER_HOST is on the allow-list: %v", env)
	}
}

func TestEnvironmentForwardsCredentialSocket(t *testing.T) {
	t.Setenv("CREDENTIAL_SOCKET", "/tmp/custom-credentials.sock")
	env := New("box").environment(nil)
	if envValue(env, "CREDENTIAL_SOCKET") != "/tmp/custom-credentials.sock" {
		t.Fatalf("CREDENTIAL_SOCKET not forwarded: %v", env)
	}
}

func TestEnvironmentForwardsNpmPrefix(t *testing.T) {
	t.Setenv("NPM_CONFIG_PREFIX", "/workspace/home/.local")
	env := New("box").environment(nil)
	if envValue(env, "NPM_CONFIG_PREFIX") != "/workspace/home/.local" {
		t.Fatalf("NPM_CONFIG_PREFIX not forwarded: %v", env)
	}
}

func TestMachinePathsComeFromEnvironment(t *testing.T) {
	t.Setenv("DSH_YAWN_WORKSPACE", "")
	t.Setenv("DSH_YAWN_STATE_DIR", "")
	defaults := New("box")
	if defaults.defaultWorkspacePath != platformDefaultWorkspace() ||
		defaults.stateDir != platformDefaultStateDir() ||
		defaults.volumeRoot != defaultVolumeRoot {
		t.Fatalf("empty env changed defaults: workspace=%q state=%q volume=%q",
			defaults.defaultWorkspacePath, defaults.stateDir, defaults.volumeRoot)
	}

	t.Setenv("DSH_YAWN_WORKSPACE", "/Volumes/work/repository")
	t.Setenv("DSH_YAWN_STATE_DIR", "/Users/sandbox/.dsh-yawn")
	configured := New("box")
	if configured.defaultWorkspacePath != "/Volumes/work/repository" ||
		configured.stateDir != "/Users/sandbox/.dsh-yawn" ||
		configured.volumeRoot != defaultVolumeRoot {
		t.Fatalf("environment not applied: workspace=%q state=%q volume=%q",
			configured.defaultWorkspacePath, configured.stateDir, configured.volumeRoot)
	}
	if configured.workspacePath() != "/Volumes/work/repository" {
		t.Fatalf("workspace path = %q", configured.workspacePath())
	}
}

func TestResolveMissingLeafThroughSymlink(t *testing.T) {
	d, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	real := filepath.Join(d, "real")
	if err := os.Mkdir(real, 0755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(d, "link")
	if err := os.Symlink(real, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	display, canonical, err := resolve(filepath.Join(link, "missing"), "")
	if err != nil {
		t.Fatal(err)
	}
	if display != filepath.Join(link, "missing") || canonical != filepath.Join(real, "missing") {
		t.Fatalf("got %q %q", display, canonical)
	}
}

// newSetupService returns a service whose machine state and workspace volume
// are temporary, so a setup test never touches /var/lib/dsh-yawn or /workspace.
func newSetupService(t *testing.T) *Service {
	t.Helper()
	service := New("box")
	service.stateDir = t.TempDir()
	service.volumeRoot = t.TempDir()
	return service
}

func setupHookPath(workspace string) string {
	name := "setup"
	if runtime.GOOS == "windows" {
		name = "setup.ps1"
	}
	return filepath.Join(workspace, ".agents", name)
}

func setupHookLabel() string {
	if runtime.GOOS == "windows" {
		return "powershell.exe"
	}
	return ".agents/setup"
}

func writeSetupHook(t *testing.T, workspace, unixBody, windowsBody string) string {
	t.Helper()
	hook := setupHookPath(workspace)
	if err := os.MkdirAll(filepath.Dir(hook), 0755); err != nil {
		t.Fatal(err)
	}
	body := unixBody
	if runtime.GOOS == "windows" {
		body = windowsBody
	}
	writeFile(t, hook, body, 0755)
	return hook
}

// newSetupWorkspace returns a workspace that already holds the checkout, as a
// workspace volume has after a wake, plus the platform setup hook that records
// every run. The returned path counts the runs.
func newSetupWorkspace(t *testing.T) (string, string) {
	t.Helper()
	workspace := t.TempDir()
	writeSetupHook(t, workspace,
		"#!/bin/sh\nprintf 'x' >> .setup-count\n",
		"Add-Content -LiteralPath '.setup-count' -Value 'x' -NoNewline\n")
	if err := os.Mkdir(filepath.Join(workspace, ".git"), 0755); err != nil {
		t.Fatal(err)
	}
	return workspace, filepath.Join(workspace, ".setup-count")
}

// repositorySetup is the request a repository session sends. The checkout is
// already there, so the URL is never cloned; it only says the workspace holds
// a repository, whose `.agents/setup` hook then runs.
func repositorySetup(workspace string) *connect.Request[v1.SetupRequest] {
	return connect.NewRequest(&v1.SetupRequest{
		RepositoryUrl: "https://example.invalid/repository.git",
		Workspace:     workspace,
	})
}

// setupRuns counts the runs the test hook recorded.
func setupRuns(t *testing.T, countFile string) int {
	t.Helper()
	content, err := os.ReadFile(countFile)
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return len(content)
}

func TestSetupRunsOnANewMachine(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, countFile := newSetupWorkspace(t)
	service := newSetupService(t)

	response, err := service.Setup(context.Background(), repositorySetup(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if !response.Msg.Ran {
		t.Fatal("setup did not run on a new machine")
	}
	if _, err := os.Stat(service.markerPath()); err != nil {
		t.Fatalf("setup marker was not written: %v", err)
	}
	if runs := setupRuns(t, countFile); runs != 1 {
		t.Fatalf("setup ran %d times on a new machine, want 1", runs)
	}
}

func TestSetupSkipsSetupOnTheSameMachine(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, countFile := newSetupWorkspace(t)
	service := newSetupService(t)

	if _, err := service.Setup(context.Background(), repositorySetup(workspace)); err != nil {
		t.Fatal(err)
	}
	second, err := service.Setup(context.Background(), repositorySetup(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if second.Msg.Ran {
		t.Fatal("setup reported a run on a machine that already ran it")
	}
	if runs := setupRuns(t, countFile); runs != 1 {
		t.Fatalf("setup ran %d times on one machine, want 1", runs)
	}
}

func TestSetupIgnoresTheOldGitMarker(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, countFile := newSetupWorkspace(t)
	legacyMarker := filepath.Join(workspace, ".git", ".agents-setup-done")
	writeFile(t, legacyMarker, "complete\n", 0644)
	service := newSetupService(t)

	response, err := service.Setup(context.Background(), repositorySetup(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if !response.Msg.Ran {
		t.Fatal("the old .git marker suppressed setup on a new machine")
	}
	if runs := setupRuns(t, countFile); runs != 1 {
		t.Fatalf("setup ran %d times, want 1", runs)
	}
	if _, err := os.Stat(legacyMarker); !os.IsNotExist(err) {
		t.Fatalf("old .git marker was not removed: %v", err)
	}
}

func TestSetupNeverRunsAResumeHook(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, _ := newSetupWorkspace(t)
	writeFile(t, filepath.Join(workspace, ".agents", "resume"), "#!/bin/sh\nprintf resumed > .resumed\n", 0755)
	writeFile(t, filepath.Join(workspace, ".agents", "resume.ps1"), "Set-Content -LiteralPath '.resumed' -Value 'resumed'\n", 0755)
	service := newSetupService(t)

	for range 2 {
		if _, err := service.Setup(context.Background(), repositorySetup(workspace)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filepath.Join(workspace, ".resumed")); !os.IsNotExist(err) {
		t.Fatalf("a .agents/resume hook ran: %v", err)
	}
}

func TestFailedSetupIsNotRemembered(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace := t.TempDir()
	if err := os.Mkdir(filepath.Join(workspace, ".git"), 0755); err != nil {
		t.Fatal(err)
	}
	writeSetupHook(t, workspace,
		"#!/bin/sh\nprintf 'x' >> .setup-count\necho 'ERR_PNPM_OUTDATED_LOCKFILE: fake'\necho 'install failed' >&2\nexit 1\n",
		"Add-Content -LiteralPath '.setup-count' -Value 'x' -NoNewline\nWrite-Output 'ERR_PNPM_OUTDATED_LOCKFILE: fake'\n[Console]::Error.WriteLine('install failed')\nexit 1\n")
	service := newSetupService(t)

	_, err := service.Setup(context.Background(), repositorySetup(workspace))
	if err == nil {
		t.Fatal("a failing setup returned no error")
	}
	for _, want := range []string{
		setupHookLabel() + ": exit status 1",
		"ERR_PNPM_OUTDATED_LOCKFILE: fake",
		"install failed",
	} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("setup error %q does not mention %q", err, want)
		}
	}
	if _, err := os.Stat(service.markerPath()); !os.IsNotExist(err) {
		t.Fatalf("a failed setup wrote the marker: %v", err)
	}
	// The next start on the same machine tries again.
	if _, err := service.Setup(context.Background(), repositorySetup(workspace)); err == nil {
		t.Fatal("a second setup returned no error")
	}
	if runs := setupRuns(t, filepath.Join(workspace, ".setup-count")); runs != 2 {
		t.Fatalf("failed setup ran %d times, want 2", runs)
	}
}

// A setup hook may leave a process behind that inherited its output, such as a
// server started in the background. Setup must not wait for that process to
// release the pipes.
func TestSetupDoesNotWaitForBackgroundChildren(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, countFile := newSetupWorkspace(t)
	writeSetupHook(t, workspace,
		"#!/bin/sh\nsleep 10 &\nprintf 'x' >> .setup-count\n",
		"Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 10' -WorkingDirectory $env:TEMP -NoNewWindow\nAdd-Content -LiteralPath '.setup-count' -Value 'x' -NoNewline\n")
	service := newSetupService(t)

	started := time.Now()
	response, err := service.Setup(context.Background(), repositorySetup(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if !response.Msg.Ran {
		t.Fatal("setup did not run")
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("setup waited %v for a background child", elapsed)
	}
	if runs := setupRuns(t, countFile); runs != 1 {
		t.Fatalf("setup ran %d times, want 1", runs)
	}
}

func TestTailBufferKeepsTheEndOfAStream(t *testing.T) {
	tests := []struct {
		name   string
		limit  int
		writes []string
		want   string
	}{
		{name: "keeps the last lines", limit: 8, writes: []string{"one\n", "two\n", "three\n"}, want: "three\n"},
		{name: "keeps a line that begins at the cut", limit: 4, writes: []string{"abc\n", "def\n"}, want: "def\n"},
		{name: "keeps a line after a mid-line window", limit: 3, writes: []string{"a\n", "a\n", "aa\n"}, want: "aa\n"},
		{name: "drops the partial first line", limit: 8, writes: []string{"0123456789\ntail"}, want: "tail"},
		{name: "keeps a single partial line", limit: 4, writes: []string{"abcdefgh"}, want: "efgh"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			buffer := &tailBuffer{limit: test.limit}
			for _, chunk := range test.writes {
				if _, err := buffer.Write([]byte(chunk)); err != nil {
					t.Fatal(err)
				}
			}
			if got := buffer.String(); got != test.want {
				t.Fatalf("tail buffer kept %q, want %q", got, test.want)
			}
		})
	}
}

func TestSetupRestoresGitCredentialHelperOnAMachineThatAlreadyRanSetup(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	service := newSetupService(t)
	writeFile(t, service.markerPath(), "complete\n", 0644)

	response, err := service.Setup(context.Background(), connect.NewRequest(&v1.SetupRequest{Workspace: t.TempDir()}))
	if err != nil {
		t.Fatal(err)
	}
	if response.Msg.Ran {
		t.Fatal("setup ran on a machine that already ran it")
	}
	config, err := os.ReadFile(filepath.Join(home, ".gitconfig"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(config), "git-credential") {
		t.Fatalf("credential helper was not restored: %s", config)
	}
}

func TestSetupReplacesMultipleGitCredentialHelpers(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	configPath := filepath.Join(home, ".gitconfig")
	writeFile(t, configPath, "[credential]\n\thelper = store\n\thelper = cache\n", 0644)
	service := newSetupService(t)
	if _, err := service.Setup(context.Background(), connect.NewRequest(&v1.SetupRequest{Workspace: t.TempDir()})); err != nil {
		t.Fatal(err)
	}
	config, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(config), "git-credential") {
		t.Fatalf("credential helper was not set: %s", config)
	}
}

func TestSetupClonesBelowFilesystemRoot(t *testing.T) {
	home := t.TempDir()
	source := t.TempDir()
	filesystemRoot := t.TempDir()
	workspace := filepath.Join(filesystemRoot, "repository")
	t.Setenv("HOME", home)

	service := newSetupService(t)
	commands := [][]string{
		{"git", "init", "--initial-branch=main"},
		{"git", "add", "README.md"},
		{"git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "initial"},
	}
	writeFile(t, filepath.Join(source, "README.md"), "cloned\n", 0644)
	for _, command := range commands {
		if err := service.run(context.Background(), source, command...); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(filesystemRoot, "lost+found"), 0700); err != nil {
		t.Fatal(err)
	}

	response, err := service.Setup(context.Background(), connect.NewRequest(&v1.SetupRequest{
		RepositoryUrl: source,
		Workspace:     workspace,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if !response.Msg.Ran {
		t.Fatal("setup did not run")
	}
	content, err := os.ReadFile(filepath.Join(workspace, "README.md"))
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "cloned\n" && strings.ReplaceAll(string(content), "\r\n", "\n") != "cloned\n" {
		t.Fatalf("cloned content = %q", content)
	}
	if _, err := os.Stat(filepath.Join(workspace, "lost+found")); !os.IsNotExist(err) {
		t.Fatalf("lost+found entered the repository: %v", err)
	}
}

// A workspace without a repository is never cloned into and runs no setup
// hook: a fresh machine starts it empty, and a rebuilt one keeps what the
// session left there.
func TestSetupWithoutRepositoryKeepsTheWorkspace(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace := filepath.Join(t.TempDir(), "repository")

	service := newSetupService(t)
	response, err := service.Setup(context.Background(), connect.NewRequest(&v1.SetupRequest{Workspace: workspace}))
	if err != nil {
		t.Fatal(err)
	}
	if !response.Msg.Ran {
		t.Fatal("setup did not run")
	}
	entries, err := os.ReadDir(workspace)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("fresh workspace has %d entries, want none", len(entries))
	}

	writeFile(t, filepath.Join(workspace, "notes.md"), "kept\n", 0644)
	// A hook the session happened to write is not a repository's setup.
	writeSetupHook(t, workspace,
		"#!/bin/sh\nprintf ran > .hook-ran\n",
		"Set-Content -LiteralPath '.hook-ran' -Value 'ran'\n")
	rebuilt := newSetupService(t)
	if _, err := rebuilt.Setup(context.Background(), connect.NewRequest(&v1.SetupRequest{Workspace: workspace})); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(workspace, "notes.md")); err != nil {
		t.Fatalf("rebuilt machine lost the session's file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(workspace, ".git")); !os.IsNotExist(err) {
		t.Fatalf("workspace without a repository got a .git: %v", err)
	}
	if _, err := os.Stat(filepath.Join(workspace, ".hook-ran")); !os.IsNotExist(err) {
		t.Fatalf("setup ran a hook in a workspace without a repository: %v", err)
	}
}
