export class PreparationTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Question preparation reached its ${Math.round(timeoutMs / 1000)}-second limit. Completed analysis is kept for retry. No incomplete review was accepted.`);
    this.name = "PreparationTimeoutError";
  }
}

/** One deadline for the run, including repairs. Late provider results cannot win. */
export async function withPreparationBudget<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  action: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new Error("Preparation timeout must be positive.");
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason ?? new Error("Preparation stopped."));
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new PreparationTimeoutError(timeoutMs)), timeoutMs);
  let rejectAborted!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", rejectAborted, { once: true });
  });
  try { return await Promise.race([action(controller.signal), aborted]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", rejectAborted);
  }
}
