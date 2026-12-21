//go:build linux

package service

func platformDefaultStateDir() string {
	return defaultStateDir
}

func platformDefaultWorkspace() string {
	return defaultWorkspace
}
