//go:build iduntest

package main

// Only integration-test builds can override routing or substitute a fake SSH.
const fixtures = true
