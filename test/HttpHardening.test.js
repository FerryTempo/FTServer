import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import {
  basicAuthPassword,
  errorHandler,
  healthHandler,
  installProcessHandlers,
  requireDebugAuth,
} from '../src/HttpHardening.js';

function fakeResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    headersSent: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    type() {
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

function runAuth(env, authorization) {
  const response = fakeResponse();
  let passed = false;
  requireDebugAuth(env)({ headers: { authorization } }, response, () => {
    passed = true;
  });
  return { passed, response };
}

describe('requireDebugAuth', () => {
  test('lets the right password through, with any user name', () => {
    expect(runAuth({ DEBUG_PASSWORD: 's3cret' }, basic('matthew', 's3cret')).passed).toBe(true);
    expect(runAuth({ DEBUG_PASSWORD: 's3cret' }, basic('', 's3cret')).passed).toBe(true);
  });

  test('asks for credentials when they are missing or wrong', () => {
    for (const authorization of [undefined, basic('a', 'wrong'), 'Bearer s3cret', 'Basic !!!']) {
      const { passed, response } = runAuth({ DEBUG_PASSWORD: 's3cret' }, authorization);
      expect(passed).toBe(false);
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toMatch(/^Basic /);
    }
  });

  test('is closed on Render without a password, and open locally', () => {
    const deployed = runAuth({ RENDER: 'true' }, undefined);
    expect(deployed.passed).toBe(false);
    expect(deployed.response.statusCode).toBe(503);
    expect(runAuth({}, undefined).passed).toBe(true);
  });

  test('tells crawlers not to index', () => {
    expect(runAuth({}, undefined).response.headers['x-robots-tag']).toMatch(/noindex/);
  });
});

describe('basicAuthPassword', () => {
  test('keeps colons in the password', () => {
    expect(basicAuthPassword(basic('u', 'a:b'))).toBe('a:b');
    expect(basicAuthPassword('Basic ' + Buffer.from('nocolon').toString('base64'))).toBeNull();
  });
});

describe('healthHandler', () => {
  test('answers ok with the data age, or null before the first poll', () => {
    const now = Math.round(Date.now() / 1000);
    const fresh = fakeResponse();
    healthHandler(() => now - 7)({}, fresh);
    expect(fresh.body.status).toBe('ok');
    expect(fresh.body.dataAgeSeconds).toBeGreaterThanOrEqual(7);

    const cold = fakeResponse();
    healthHandler(() => null)({}, cold);
    expect(cold.body.dataAgeSeconds).toBeNull();
  });
});

describe('errorHandler', () => {
  test('logs and answers 500 without the stack', () => {
    const logged = [];
    const response = fakeResponse();
    errorHandler({ error: (message) => logged.push(message) })(
        new Error('boom'), { method: 'GET', path: '/x' }, response, () => {});
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toMatch(/boom/);
    expect(logged[0]).toMatch(/GET \/x failed: Error: boom/);
  });

  test('keeps client error statuses such as a bad JSON body', () => {
    const response = fakeResponse();
    const error = Object.assign(new Error('bad json'), { status: 400 });
    errorHandler({ error: () => {} })(error, { method: 'POST', path: '/y' }, response, () => {});
    expect(response.statusCode).toBe(400);
  });
});

describe('installProcessHandlers', () => {
  test('logs an unhandled rejection without exiting', () => {
    const target = Object.assign(new EventEmitter(), { exit: jest.fn() });
    const logged = [];
    installProcessHandlers({ error: (message) => logged.push(message) }, target);
    target.emit('unhandledRejection', new Error('lost promise'));
    expect(target.exit).not.toHaveBeenCalled();
    expect(logged[0]).toMatch(/lost promise/);

    target.emit('uncaughtException', new Error('broken'));
    expect(target.exit).toHaveBeenCalledWith(1);
  });
});
