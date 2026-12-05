# Go analyzer fixture

Apply `scenarios/add-bulk-discount.patch`, stage `pricing/pricing.go`, and run
`cruxcue analyze`. CruxCue should identify `Total` and `pricing_test.go`.
