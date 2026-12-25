import type {ErrorRequestHandler} from 'express';

/*
 * An error that carries a 4xx status is the client's to fix, and its message
 * says how: ours from errors.ts, or express's own, for a body that is not JSON
 * for example. Anything else is a fault on this side.
 */
export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof Error) {
    const {status = 500} = error as Error & {status?: number};
    if (status >= 400 && status < 500) {
      res.status(status).type('text').send(error.message);
      return;
    }
  }

  res.status(500).type('text').send(String(error));
};
