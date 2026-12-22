//go:build linux || darwin

package service

import "golang.org/x/sys/unix"

// Used and total bytes of the filesystem holding path. Zeroes when the
// machine will not answer, which the browser renders as unavailable.
func diskUsage(path string) (used int64, total int64) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, 0
	}
	blockSize := int64(stat.Bsize)
	total = int64(stat.Blocks) * blockSize
	free := int64(stat.Bfree) * blockSize
	if total < free {
		free = total
	}
	return total - free, total
}
