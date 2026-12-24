package service

import "os"

// safeBase builds the environment a sandbox command inherits. Platform files
// define the default path and which ambient variables are allowed through, so
// a native Windows environment can be added without touching Exec or Setup.
func safeBase() map[string]string {
	environment := make(map[string]string)
	for name, value := range platformBaseEnvironment() {
		mergeEnvironmentValue(environment, name, value)
	}
	for _, name := range platformEnvironmentKeep() {
		if value, ok := os.LookupEnv(name); ok {
			mergeEnvironmentValue(environment, name, value)
		}
	}
	return environment
}

// mergeEnvironmentValue preserves request precedence on Windows, where names
// are case-insensitive and Path/PathExt can override PATH/PATHEXT.
func mergeEnvironmentValue(environment map[string]string, name, value string) {
	environment[environmentKey(name)] = value
}
