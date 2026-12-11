export function applyCoupon(subtotal, code) {
  if (code === "SAVE10") {
    return subtotal + Math.round(subtotal * 0.1);
  }
  return subtotal;
}
