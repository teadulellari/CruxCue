# TypeScript analyzer fixture

Apply `scenarios/add-bulk-discount.patch`, stage `src/pricing.ts`, and run
`cruxcue analyze`. CruxCue should identify `calculateTotal` and its test
without relying on the Java-specific analyzer.
