import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {after, before, describe, it} from 'node:test';
import express from 'express';
import {errorHandler} from '../src/errorHandler.ts';
import {BadRequestError, QueueFullError} from '../src/errors.ts';

const errors: Record<string, Error> = {
  bad: new BadRequestError('minZoom must be >= 0'),
  busy: new QueueFullError('Too many jobs are waiting'),
  broken: new Error('disk on fire'),
};

const app = express();
app.use(express.json());
app.post('/:error', ({params: {error}}) => {
  throw errors[error];
});
app.use(errorHandler);
const server = createServer(app);

async function post(path: string, body = '{}'): Promise<[number, string]> {
  const {port} = server.address() as {port: number};
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body,
  });
  return [response.status, await response.text()];
}

describe('errorHandler', () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, resolve);
    });
  });

  after(() => {
    server.close();
  });

  it('answers with the status and message of a client error', async () => {
    assert.deepEqual(await post('bad'), [400, 'minZoom must be >= 0']);
    assert.deepEqual(await post('busy'), [429, 'Too many jobs are waiting']);
  });

  it('answers 400 to a body that is not JSON', async () => {
    const [status] = await post('bad', '{oops');
    assert.equal(status, 400);
  });

  it('answers 500 to anything else', async () => {
    assert.deepEqual(await post('broken'), [500, 'Error: disk on fire']);
  });
});
