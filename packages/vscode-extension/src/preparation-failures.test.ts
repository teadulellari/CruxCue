import { expect, it, vi } from "vitest";
import { PreparationFailures } from "./preparation-failures";

it("stops automatic triggers immediately and across reloads, without blocking other repositories", async () => {
  let saved: Record<string, string> | undefined;
  let release!: () => void;
  const persist = vi.fn(async (value: Record<string, string>) => { saved = value; await new Promise<void>(resolve => { release = resolve; }); });
  const failures = new PreparationFailures(undefined, persist);
  const recording = failures.fail("/test-repo", "Evidence index 160 is outside the captured context.");
  // A Git notification arriving while persistence is pending already sees failure.
  expect(failures.get("/test-repo")).toContain("160");
  expect(failures.get("/other-repo")).toBeUndefined();
  release(); await recording;
  const reloaded = new PreparationFailures(saved, async value => { saved = value; });
  for (let notification = 0; notification < 10; notification++) expect(reloaded.get("/test-repo")).toContain("160");
  await reloaded.retry("/test-repo");
  expect(new PreparationFailures(saved, async () => {}).get("/test-repo")).toBeUndefined();
});
