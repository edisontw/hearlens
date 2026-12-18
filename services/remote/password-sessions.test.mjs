import test from "node:test";
import assert from "node:assert/strict";
import { createPasswordRecord, createPasswordSessions, validPasswordRecord } from "./password-sessions.mjs";

const password = "synthetic fixture password 123";
const origin = "https://hearlens.example.test";
function request(cookie) { return { headers: { cookie: cookie?.split(";")[0] } }; }

test("passwords use salted scrypt and sessions expire, rotate and revoke", async () => {
  const record = await createPasswordRecord(password);
  assert.ok(validPasswordRecord(record));
  assert.notEqual(record.hash, password);
  assert.notEqual(record.salt, (await createPasswordRecord(password)).salt);
  await assert.rejects(createPasswordRecord("short"));
  let now = 1000;
  const sessions = createPasswordSessions({ now: () => now });
  sessions.update(record);
  assert.equal((await sessions.login("incorrect", "remote", origin)).status, 401);
  const login = await sessions.login(password, "remote", origin);
  assert.equal(login.status, 200);
  assert.match(login.cookie, /HttpOnly; SameSite=Strict/);
  assert.match(login.cookie, /; Secure$/);
  assert.ok(sessions.lookup(request(login.cookie), "remote", origin));
  assert.equal(sessions.lookup(request(login.cookie), "remote", "https://other.example"), null);
  assert.equal(sessions.lookup(request(login.cookie), "local", origin), null);
  sessions.logout(request(login.cookie), "remote");
  assert.equal(sessions.lookup(request(login.cookie), "remote", origin), null);
  const second = await sessions.login(password, "local", "http://127.0.0.1:18445");
  now += 8 * 60 * 60 * 1000 + 1;
  assert.equal(sessions.lookup(request(second.cookie), "local", "http://127.0.0.1:18445"), null);
  now = 1000;
  const third = await sessions.login(password, "remote", origin);
  sessions.update(await createPasswordRecord("another synthetic password 456"));
  assert.equal(sessions.lookup(request(third.cookie), "remote", origin), null);
});

test("login is disabled until configured and attempts are rate limited", async () => {
  let now = 1;
  const sessions = createPasswordSessions({ now: () => now });
  assert.equal((await sessions.login(password, "local", origin)).status, 503);
  sessions.update(await createPasswordRecord(password));
  for (let i = 0; i < 8; i++) assert.equal((await sessions.login("wrong", "local", origin)).status, 401);
  assert.equal((await sessions.login(password, "local", origin)).status, 429);
  now += 60001;
  assert.equal((await sessions.login(password, "local", origin)).status, 200);
});
