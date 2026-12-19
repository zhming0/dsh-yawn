//go:build linux

package service

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
)

// aptCacheLimitBytes bounds the .deb cache the workspace volume carries. The
// cache only changes how long a setup takes, never what it produces, so the
// cap trades wake speed for volume space.
const aptCacheLimitBytes = 2 << 30

func (s *Service) preparePackageCache() error {
	return os.MkdirAll(filepath.Join(s.aptCacheDir(), "partial"), 0755)
}

func (s *Service) trimPackageCache(ctx context.Context) {
	s.trimAptCache(ctx)
}

// trimAptCache drops the .deb files the configured sources no longer offer,
// then clears the cache outright when it is still over the cap. Every failure
// is ignored: the cache only changes how long a setup takes, so a machine
// whose cache could not be trimmed still has a working setup.
func (s *Service) trimAptCache(ctx context.Context) {
	cache := s.aptCacheDir()
	debs, err := filepath.Glob(filepath.Join(cache, "*.deb"))
	if err != nil || len(debs) == 0 {
		return
	}
	_ = s.run(ctx, s.volumeRoot, "sudo", "-n", "apt-get", "-qq", "autoclean")
	cached, err := directoryBytes(cache)
	if err == nil && cached > aptCacheLimitBytes {
		_ = s.run(ctx, s.volumeRoot, "sudo", "-n", "apt-get", "-qq", "clean")
	}
}

// directoryBytes is the total size of the regular files under root.
func directoryBytes(root string) (int64, error) {
	var total int64
	err := filepath.WalkDir(root, func(_ string, entry fs.DirEntry, walkError error) error {
		if walkError != nil {
			return walkError
		}
		if entry.IsDir() {
			return nil
		}
		info, infoError := entry.Info()
		if infoError != nil {
			return infoError
		}
		if info.Mode().IsRegular() {
			total += info.Size()
		}
		return nil
	})
	return total, err
}
