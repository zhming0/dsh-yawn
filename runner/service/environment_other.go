//go:build !unix && !windows

package service

// Keep the Unix defaults until the native Windows environment lands.
func platformBaseEnvironment() map[string]string {
	return map[string]string{"PATH": "/usr/local/bin:/usr/bin:/bin"}
}

func platformEnvironmentKeep() []string {
	return []string{
		"PATH",
		"HOME",
		"LANG",
		"LC_ALL",
		"LC_CTYPE",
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

func environmentKey(name string) string {
	return name
}
