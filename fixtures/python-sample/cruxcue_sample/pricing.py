from decimal import Decimal


def calculate_total(unit_price: Decimal, quantity: int) -> Decimal:
    if quantity < 1:
        raise ValueError("quantity must be positive")
    return unit_price * quantity
