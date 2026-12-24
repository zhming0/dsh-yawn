//go:build !unix && !windows

package service

func credentialHelperCommand() string {
	return "!dsh-yawn-runner git-credential"
}
