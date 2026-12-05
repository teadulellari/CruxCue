from decimal import Decimal

import pytest

from cruxcue_sample.pricing import calculate_total


def test_calculate_total_multiplies_price_and_quantity() -> None:
    assert calculate_total(Decimal("12.50"), 2) == Decimal("25.00")


def test_calculate_total_rejects_zero_quantity() -> None:
    with pytest.raises(ValueError):
        calculate_total(Decimal("12.50"), 0)
