export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError('not_found', `${what} not found`, 404);
export const forbidden = (msg = 'Not allowed') => new AppError('forbidden', msg, 403);
export const badRequest = (msg: string, details?: unknown) => new AppError('bad_request', msg, 400, details);
