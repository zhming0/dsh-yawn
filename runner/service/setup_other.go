//go:build !linux

package service

import "context"

func (s *Service) preparePackageCache() error {
	return nil
}

func (s *Service) trimPackageCache(context.Context) {}
