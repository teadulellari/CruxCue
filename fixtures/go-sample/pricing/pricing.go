package pricing

func Total(unitPrice float64, quantity int) float64 {
	if quantity < 1 {
		panic("quantity must be positive")
	}
	return unitPrice * float64(quantity)
}
