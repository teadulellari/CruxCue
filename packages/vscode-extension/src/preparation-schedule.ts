/** Git metadata events may be caused by our own reads. Only an actual saved
 * edit resets the quiet period; repeated metadata events cannot starve it. */
export class PreparationSchedule {
  #timer: ReturnType<typeof setTimeout> | undefined;
  queue(action: () => void, delayMs: number, savedEdit = false): void {
    if (this.#timer !== undefined && !savedEdit) return;
    this.cancel();
    this.#timer = setTimeout(() => { this.#timer = undefined; action(); }, delayMs);
  }
  cancel(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
