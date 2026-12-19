//go:build unix

package service

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"syscall"
)

func version(info os.FileInfo) string {
	stat, _ := info.Sys().(*syscall.Stat_t)
	hash := sha256.New()
	if stat == nil {
		// A hash never reports a write failure.
		_, _ = fmt.Fprintf(hash, "%d:%d:%d", info.Size(), info.ModTime().UnixNano(), info.Mode())
	} else {
		_, _ = fmt.Fprintf(hash, "%d:%d:%d:%d:%d", stat.Dev, stat.Ino, info.Size(), info.ModTime().UnixNano(), info.Mode())
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func executableFile(info os.FileInfo) bool {
	return !info.IsDir() && info.Mode()&0111 != 0
}
