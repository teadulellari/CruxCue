# Edge-case analyzer fixtures

`scenarios.json` is a deterministic recipe used by the release-fixture tests.
It generates a real invalid-UTF-8 binary change and a large source file at test
time, avoiding opaque binaries and multi-megabyte generated files in Git.
