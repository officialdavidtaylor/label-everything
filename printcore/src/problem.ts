export class Problem extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function check(condition: unknown, status: number, message: string): asserts condition {
  if (!condition) throw new Problem(status, message);
}
