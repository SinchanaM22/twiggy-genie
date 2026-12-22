/** Typed, user-facing error. `code` is stable and machine-readable; `hint` tells the agent what to do next. */
export class AppError extends Error {
  constructor(public code: string, message: string, public hint?: string, public status = 400, public details?: unknown) {
    super(message);
  }
}
