import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createApiRouter } from './api.ts';
import { ensureDatabaseSeeded } from '../db/repository.ts';
import { createSignedSessionToken } from '../utils/domain.ts';
import { getSessionSecret } from '../utils/session.ts';
import { db, resetFirestoreSyncStateForTesting } from '../../src/db/index.ts';
import { users } from '../../src/db/schema.ts';

async function withTestServer(fn: (baseUrl: string, token: string) => Promise<void>) {
  await ensureDatabaseSeeded();
  const allUsers = await db.select().from(users);
  const adminUser = allUsers.find((u) => u.roleCode === 'admin') || allUsers[0];
  assert.ok(adminUser, 'Seeded user must exist');

  const token = createSignedSessionToken(
    { userId: adminUser.id, username: adminUser.username },
    getSessionSecret(),
  );

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', createApiRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  try {
    await fn(baseUrl, token);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    resetFirestoreSyncStateForTesting();
  }
}

test('authenticated endpoints respond fast, paginate cleanly, strip file blobs from lists, and handle missing class 404', async () => {
  await withTestServer(async (baseUrl, token) => {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const t0 = performance.now();
    const dashRes = await fetch(`${baseUrl}/dashboard`, { headers });
    assert.equal(dashRes.status, 200);
    const dashJson = (await dashRes.json()) as { stats: { totalStudents: number } };
    assert.ok(dashJson.stats.totalStudents > 0);
    assert.ok(performance.now() - t0 < 500, 'Dashboard should respond in < 500ms');

    const stuRes = await fetch(`${baseUrl}/students?page=1&limit=20`, { headers });
    assert.equal(stuRes.status, 200);
    const stuJson = (await stuRes.json()) as { items: unknown[]; total: number; totalPages: number };
    assert.equal(stuJson.items.length, 20);
    assert.ok(stuJson.total > 20);
    assert.equal(stuJson.totalPages, Math.ceil(stuJson.total / 20));

    const archRes = await fetch(`${baseUrl}/archives?page=1&limit=12`, { headers });
    assert.equal(archRes.status, 200);
    const archJson = (await archRes.json()) as { items: Array<Record<string, unknown>> };
    for (const item of archJson.items) {
      assert.equal('file_data_url' in item, false, 'Archives list must omit file_data_url blob');
    }

    const logRes = await fetch(`${baseUrl}/activity-logs?limit=5`, { headers });
    assert.equal(logRes.status, 200);
    const logJson = (await logRes.json()) as { items: unknown[] };
    assert.ok(logJson.items.length <= 5);

    const missingClsRes = await fetch(`${baseUrl}/master/classes/999999/homeroom`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ homeroom_teacher: 'Test' }),
    });
    assert.equal(missingClsRes.status, 404);

    // Create a user with password, logout, and verify username, @username, and email login all succeed
    const suffix = Date.now();
    const createUserRes = await fetch(`${baseUrl}/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: `uji_${suffix}`,
        full_name: 'Guru Uji Login',
        email: `uji_${suffix}@example.com`,
        password: 'Password123!',
        role_code: 'guru',
      }),
    });
    assert.equal(createUserRes.status, 200);
    const createdUserJson = (await createUserRes.json()) as { item: { id: number } };

    const logoutRes = await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers });
    assert.equal(logoutRes.status, 200);

    for (const loginIdentifier of [`uji_${suffix}`, `@uji_${suffix}`, `UJI_${suffix}`, `uji_${suffix}@example.com`]) {
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginIdentifier, password: 'Password123!' }),
      });
      assert.equal(loginRes.status, 200, `Login should succeed for ${loginIdentifier}`);
      const loginJson = (await loginRes.json()) as { ok: boolean; token: string; user: { username: string } };
      assert.equal(loginJson.ok, true);
      assert.ok(loginJson.token.startsWith('sddk1.'));
      assert.equal(loginJson.user.username, `uji_${suffix}`);

      const statusRes = await fetch(`${baseUrl}/auth/status`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { authenticated: boolean; user: { username: string } };
      assert.equal(statusJson.authenticated, true);
      assert.equal(statusJson.user.username, `uji_${suffix}`);
    }

    // Update user password and verify new password works
    const updPassRes = await fetch(`${baseUrl}/users/${createdUserJson.item.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        full_name: 'Guru Uji Login Updated',
        email: `uji_${suffix}@example.com`,
        password: 'NewPassword99!',
      }),
    });
    assert.equal(updPassRes.status, 200);

    const reloginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `uji_${suffix}`, password: 'NewPassword99!' }),
    });
    assert.equal(reloginRes.status, 200);

    // Clean up test user row from in-memory store
    const delUserRes = await fetch(`${baseUrl}/users/${createdUserJson.item.id}`, {
      method: 'DELETE',
      headers,
    });
    // DELETE /api/users/:id may not exist; ignore status
    void delUserRes;
  });
});
