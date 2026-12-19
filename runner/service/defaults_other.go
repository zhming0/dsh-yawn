//go:build !linux && !darwin

package service

func platformDefaultStateDir() string {
	return defaultStateDir
}

func platformDefaultWorkspace() string {
	return defaultWorkspace
}
