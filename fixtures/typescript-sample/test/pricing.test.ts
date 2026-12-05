import { calculateTotal } from "../src/pricing.js";

if (calculateTotal(12.5, 2) !== 25) throw new Error("incorrect total");
