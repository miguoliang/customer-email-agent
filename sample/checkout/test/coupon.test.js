import test from "node:test";
import assert from "node:assert/strict";
import { applyCoupon } from "../src/coupon.js";

test("SAVE10 takes 10 percent off", () => {
  assert.equal(applyCoupon(100, "SAVE10"), 90);
});

test("unknown coupon leaves the subtotal unchanged", () => {
  assert.equal(applyCoupon(100, "NONE"), 100);
});
