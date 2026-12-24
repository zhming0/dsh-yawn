//go:build unix

package service

func credentialHelperCommand() string {
	return "!dsh-yawn-runner git-credential"
}
