import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';

const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { hashPassword } = await import('../src/services/auth.service.js');

let mongod: MongoMemoryReplSet;
const app = createApp();

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  await User.deleteMany({});
  await User.create([
    { name: 'Ada Admin', email: 'admin@x.com', role: 'admin', passwordHash: await hashPassword('password-123') },
    { name: 'Walt Worker', email: 'walt@x.com', role: 'worker', passwordHash: await hashPassword('password-123') },
  ]);
});

const login = (email: string, password = 'password-123') => request(app).post('/api/auth/login').send({ email, password });

describe('auth', () => {
  it('logs in, sets an HTTP-only cookie and never leaks the hash', async () => {
    const res = await login('ADMIN@x.com');
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: expect.any(String), name: 'Ada Admin', email: 'admin@x.com', role: 'admin' });
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(res.headers['set-cookie']?.[0]).toMatch(/wt_session=.*HttpOnly/i);
  });

  it('rejects bad credentials with a generic message', async () => {
    const wrongPw = await login('admin@x.com', 'nope');
    const unknown = await login('ghost@x.com');
    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPw.body.error.message).toBe(unknown.body.error.message);
  });

  it('validates input', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('/me requires a session', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'walt@x.com', password: 'password-123' });
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('worker');
  });

  it('enforces roles on the server', async () => {
    const worker = request.agent(app);
    await worker.post('/api/auth/login').send({ email: 'walt@x.com', password: 'password-123' });
    expect((await worker.get('/api/admin/anything')).status).toBe(403);

    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
    expect((await admin.get('/api/admin/anything')).status).toBe(404); // passes the gate, no such route yet
    expect((await admin.get('/api/worker/anything')).status).toBe(403);
  });

  it('invalidates sessions on deactivation and tokenVersion bump', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'walt@x.com', password: 'password-123' });
    await User.updateOne({ email: 'walt@x.com' }, { $inc: { tokenVersion: 1 } });
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    expect((await login('walt@x.com')).status).toBe(200);
    await User.updateOne({ email: 'walt@x.com' }, { isActive: false });
    expect((await login('walt@x.com')).status).toBe(401);
  });

  it('logout clears the cookie', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie']?.[0]).toMatch(/wt_session=;/);
  });
});
