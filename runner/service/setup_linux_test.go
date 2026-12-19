//go:build linux

package service

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestLinuxSetupCreatesAptCacheDirectory(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	workspace, _ := newSetupWorkspace(t)
	service := newSetupService(t)

	if _, err := service.Setup(context.Background(), repositorySetup(workspace)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(service.aptCacheDir(), "partial")); err != nil {
		t.Fatalf("apt cache directory was not created: %v", err)
	}
}
