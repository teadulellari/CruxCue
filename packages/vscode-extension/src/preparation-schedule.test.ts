import { afterEach, expect, it, vi } from "vitest";
import { PreparationSchedule } from "./preparation-schedule";
afterEach(() => vi.useRealTimers());
it("starts once after the quiet period despite repeated private-index notifications", () => {
  vi.useFakeTimers(); const action = vi.fn(); const schedule = new PreparationSchedule();
  schedule.queue(action, 5000);
  for (let i = 0; i < 9; i++) { vi.advanceTimersByTime(500); schedule.queue(action, 5000); }
  expect(action).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(action).toHaveBeenCalledTimes(1);
});
it("waits for the last real save and cancels queued work when stopped", () => {
  vi.useFakeTimers(); const action = vi.fn(); const schedule = new PreparationSchedule();
  schedule.queue(action, 5000); vi.advanceTimersByTime(4000);
  schedule.queue(action, 5000, true); vi.advanceTimersByTime(4999);
  expect(action).not.toHaveBeenCalled(); vi.advanceTimersByTime(1);
  expect(action).toHaveBeenCalledTimes(1);
  schedule.queue(action, 5000); schedule.cancel(); vi.advanceTimersByTime(10000);
  expect(action).toHaveBeenCalledTimes(1);
});
