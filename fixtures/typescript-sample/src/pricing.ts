export function calculateTotal(unitPrice: number, quantity: number): number {
  if (quantity < 1) throw new Error("quantity must be positive");
  return unitPrice * quantity;
}
