//go:build !unix && !windows

package service

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
)

func version(_ string, info os.FileInfo) string {
	hash := sha256.New()
	// A hash never reports a write failure.
	_, _ = fmt.Fprintf(hash, "%d:%d:%d", info.Size(), info.ModTime().UnixNano(), info.Mode())
	return hex.EncodeToString(hash.Sum(nil))
}
