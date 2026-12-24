//go:build windows

package service

import "strings"

func environmentKey(name string) string {
	return strings.ToUpper(name)
}

func platformBaseEnvironment() map[string]string {
	return map[string]string{
		"PATH": `C:\Windows\System32;C:\Windows;C:\Windows\System32\WindowsPowerShell\v1.0;C:\Program Files\PowerShell\7`,
	}
}

func platformEnvironmentKeep() []string {
	return []string{
		"PATH",
		"PATHEXT",
		"HOME",
		"USERPROFILE",
		"HOMEDRIVE",
		"HOMEPATH",
		"LOCALAPPDATA",
		"APPDATA",
		"TEMP",
		"TMP",
		"USERNAME",
		"USERDOMAIN",
		"COMPUTERNAME",
		"OS",
		"ComSpec",
		"SystemRoot",
		"WINDIR",
		"ProgramFiles",
		"ProgramFiles(x86)",
		"ProgramData",
		"ALLUSERSPROFILE",
		"PUBLIC",
		"NUMBER_OF_PROCESSORS",
		"PROCESSOR_ARCHITECTURE",
		"PROCESSOR_IDENTIFIER",
		"PSModulePath",
		"PSModuleAnalysisCachePath",
		"PSExecutionPolicyPreference",
		"POWERSHELL_DISTRIBUTION_CHANNEL",
		"POWERSHELL_UPDATECHECK",
		"PROMPT",
		"SystemDrive",
		"CommonProgramFiles",
		"CommonProgramFiles(x86)",
		"CommonProgramW6432",
		"ProgramW6432",
		"PROCESSOR_LEVEL",
		"PROCESSOR_REVISION",
		"SESSIONNAME",
		"USERDOMAIN_ROAMINGPROFILE",
		"LOGONSERVER",
		"DriverData",
		"MISE_DATA_DIR",
		"MISE_CACHE_DIR",
		"NPM_CONFIG_PREFIX",
		"DOCKER_HOST",
		"CREDENTIAL_SOCKET",
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"NO_PROXY",
		"http_proxy",
		"https_proxy",
		"no_proxy",
	}
}
