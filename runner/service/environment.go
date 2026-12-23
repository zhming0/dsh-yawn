package service

import "os"

// safeBase builds the environment a sandbox command inherits. Platform files
// define the default path and which ambient variables are allowed through, so
// a native Windows environment can be added without touching Exec or Setup.
func safeBase() map[string]string {
	environment := platformBaseEnvironment()
	for _, name := range platformEnvironmentKeep() {
		if value, ok := os.LookupEnv(name); ok {
			environment[name] = value
		}
	}
	return environment
}
