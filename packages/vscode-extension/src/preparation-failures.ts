/** Failure latch shared by automatic triggers; only an explicit retry clears it. */
export class PreparationFailures {
  readonly #failures: Record<string, string>;
  constructor(
    saved: Record<string, string> | undefined,
    readonly persist: (value: Record<string, string>) => PromiseLike<void>,
  ) { this.#failures = { ...saved }; }

  get(repository: string): string | undefined { return this.#failures[repository]; }

  async fail(repository: string, detail: string): Promise<void> {
    this.#failures[repository] = detail;
    await this.persist({ ...this.#failures });
  }

  async retry(repository: string): Promise<void> {
    delete this.#failures[repository];
    await this.persist({ ...this.#failures });
  }
}
