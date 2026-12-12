import { expect, it } from "vitest";
import { koLabel, remainingHp } from "./mockDamage";

it("labels guaranteed and possible KO counts", () => {
  expect(koLabel(100, 100, 100)).toBe("確定1発");
  expect(koLabel(50, 50, 100)).toBe("確定2発");
  expect(koLabel(30, 50, 100)).toBe("2〜4発");
  expect(koLabel(10, 20, 100)).toBe("5発〜");
  expect(koLabel(0, 0, 50)).toBe("無効");
  expect(koLabel(10, 10, 0)).toBe("瀕死");
  expect(koLabel(10, 10, null)).toBe("—");
});

it("caps remaining HP to the computed maximum", () => {
  expect(remainingHp(200, 100)).toBe(200);
  expect(remainingHp(200, 50)).toBe(100);
  expect(remainingHp(200, 0)).toBe(0);
  expect(remainingHp(null, 50)).toBeNull();
});
