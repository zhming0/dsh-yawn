//go:build windows

package service

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

func version(path string, info os.FileInfo) string {
	hash := sha256.New()
	// A replacement via rename keeps size and mtime coarse on some filesystems,
	// so include the volume/file identity as Unix does with dev/inode.
	if info.Mode()&os.ModeSymlink == 0 {
		if file, err := os.Open(path); err == nil {
			var identity windows.ByHandleFileInformation
			if err := windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &identity); err == nil {
				_, _ = fmt.Fprintf(hash, "%d:%d:%d:", identity.VolumeSerialNumber, identity.FileIndexHigh, identity.FileIndexLow)
			}
			_ = file.Close()
		}
	}
	// A hash never reports a write failure.
	_, _ = fmt.Fprintf(hash, "%d:%d:%d", info.Size(), info.ModTime().UnixNano(), info.Mode())
	return hex.EncodeToString(hash.Sum(nil))
}
