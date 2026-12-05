# Python universal-analyzer fixture

Apply `scenarios/add-bulk-discount.patch`, stage `cruxcue_sample/pricing.py`,
and run `cruxcue analyze` or open the Change Flight Recorder. CruxCue should
identify a Python `calculate_total` region and `tests/test_pricing.py` without
using the Java analyzer.
