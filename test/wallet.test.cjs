const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { setTimeout: pause } = require("node:timers/promises");
const base = (i) => "http://127.0.0.1:310" + i;
async function request(
  i,
  path,
  code = 200,
  body,
  token,
  method = body ? "POST" : "GET",
) {
  const r = await fetch(base(i) + path, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: token ? "Bearer " + token : "",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await r.json();
  assert.equal(
    r.status,
    code,
    path + " returned " + r.status + " instead of " + code,
  );
  return result;
}
const data = (name) => ({
  email: randomUUID() + "@example.org",
  name,
  password: randomUUID(),
});
const a = data("Анна"),
  b = data("Борис");
const login = async ({ email, password }) =>
  (await request(2, "/login", 201, { email, password })).token;
const balance = async (token) =>
  Number((await request(1, "/me", 200, undefined, token)).balance);
let anna, boris, ta, tb;
const op = (kind, amount, recipient) => ({
  kind,
  amount,
  recipient,
  requestId: randomUUID(),
});
const send = async (d, code = 201) => {
  let result = await request(3, "/operations", code, d, ta);
  for (let i = 0; result.state === "pending" && i < 80; i++) {
    await pause(500);
    result = await request(3, "/operations/" + result.id, 200, undefined, ta);
  }
  assert.notEqual(result.state, "pending");
  return result;
};
test("01 | readiness of three services", { timeout: 140000 }, async () => {
  for (const i of [1, 2, 3]) {
    for (let j = 0; j < 110; j++) {
      try {
        const health = await request(i, "/health");
        assert.equal(health.status, "ok");
        console.log(health.service, health.status);
        break;
      } catch (e) {
        if (j === 109) throw e;
        await pause(1000);
      }
    }
  }
});
test("02 | create two users, hide password and reject duplicates", async () => {
  anna = await request(1, "/users", 201, a);
  boris = await request(1, "/users", 201, b);
  assert.deepEqual(Object.keys(anna).sort(), [
    "balance",
    "email",
    "id",
    "name",
  ]);
  assert.equal(Number(anna.balance), 0);
  await request(1, "/users", 409, a);
  await request(1, "/users", 400, { ...b, email: "invalid" });
  console.log("registration 201, duplicate 409, invalid email 400");
});
test("03 | invalid credentials, token and internal access", async () => {
  await request(2, "/login", 401, { email: a.email, password: randomUUID() });
  await request(1, "/me", 401, undefined, "bad");
  await request(1, "/internal/verify", 401, {
    email: a.email,
    password: a.password,
  });
  console.log("wrong password 401, invalid token 401, missing service key 401");
});
test("04 | sign in, validate identity across services and edit profile", async () => {
  ta = await login(a);
  tb = await login(b);
  assert.equal((await request(2, "/session", 200, undefined, ta)).id, anna.id);
  assert.equal(
    (await request(1, "/me", 200, { name: "Анна К." }, ta, "PATCH")).name,
    "Анна К.",
  );
  console.log("login 201, session 200, PATCH /me 200, identities match");
});
test("05 | deposit, repeat and reject conflicting key", async () => {
  const d = op("deposit", 10000);
  const first = await send(d);
  assert.equal((await send(d)).id, first.id);
  await send({ ...d, amount: 11 }, 409);
  assert.equal(await balance(ta), 10000);
  console.log("deposit 10000 twice -> balance 10000, conflict 409");
});
test("06 | concurrent transfer replay is idempotent", async () => {
  const d = op("transfer", 2500, boris.id);
  const rows = await Promise.all([send(d), send(d)]);
  assert.equal(rows[0].id, rows[1].id);
  assert.equal(rows[0].state, "completed");
  const receipt = await request(
    3,
    "/operations/" + rows[0].id,
    200,
    undefined,
    tb,
  );
  assert.equal(receipt.amount, 2500);
  await request(3, "/operations/" + randomUUID(), 404, undefined, tb);
  assert.deepEqual([await balance(ta), await balance(tb)], [7500, 2500]);
  console.log("transfer 2500 -> completed, A = 7500, B = 2500");
});
test("07 | compensate a transfer to an absent account", async () => {
  assert.equal(
    (await send(op("transfer", 1200, randomUUID()))).state,
    "compensated",
  );
  assert.equal(await balance(ta), 7500);
  console.log("unknown recipient -> compensated, A = 7500");
});
test("08 | prevent overspending during concurrent withdrawals", async () => {
  const rows = await Promise.all([
    send(op("withdraw", 6000)),
    send(op("withdraw", 6000)),
  ]);
  assert.deepEqual(rows.map((x) => x.state).sort(), ["completed", "rejected"]);
  assert.equal(await balance(ta), 1500);
  console.log("two withdrawals of 6000 -> completed + rejected, A = 1500");
});
test("09 | reject invalid operations and filter history", async () => {
  await send(op("transfer", 1, anna.id), 400);
  await send(op("deposit", -1), 400);
  await send(op("withdraw", 2.5), 400);
  assert.equal((await request(3, "/operations", 200, undefined, tb)).length, 1);
  assert.equal((await request(3, "/operations", 200, undefined, ta)).length, 5);
  console.log("invalid input 400, history A = 5, B = 1");
});
test("10 | revoke a session across service boundaries", async () => {
  await request(2, "/session", 200, undefined, ta, "DELETE");
  await request(1, "/me", 401, undefined, ta);
  await request(3, "/operations", 401, undefined, ta);
  assert.equal(await balance(tb), 2500);
  console.log("logout 200, Account 401, Transaction 401, B = 2500");
});

test("11 | обновление токенов и выход", async () => {
  const { email, password } = b;
  const pair = await request(2, "/login", 201, { email, password });
  const body = { refreshToken: pair.refreshToken };
  await request(2, "/session", 401, undefined, pair.refreshToken);
  await request(2, "/refresh", 401, { refreshToken: pair.token });
  const next = await request(2, "/refresh", 201, body);
  await request(2, "/refresh", 401, body);
  await request(1, "/me", 401, undefined, pair.token);
  assert.equal(await balance(next.token), 2500);
  await request(2, "/session", 200, undefined, next.token, "DELETE");
  await request(2, "/refresh", 401, { refreshToken: next.refreshToken });
  console.log("refresh 201, replay 401, old access 401, revoked refresh 401");
});
test("12 | повторный вход и удаление профиля", async () => {
  const user = data("Иван");
  const first = await request(1, "/users", 201, user);
  function cached() {
    return require("node:child_process")
      .execFileSync(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "redis",
          "redis-cli",
          "--raw",
          "get",
          "oni:login:" + user.email,
        ],
        { encoding: "utf8" },
      )
      .trim();
  }
  const token = await login(user);
  if (process.env.CHECK_REDIS) {
    assert.equal(cached(), first.id);
    console.log("redis: login ->", first.id);
  }
  const second = await login({ ...user, email: user.email.toUpperCase() });
  await request(2, "/login", 401, {
    email: user.email,
    password: randomUUID(),
  });
  await request(1, "/me", 409, undefined, tb, "DELETE");
  await request(1, "/me", 200, undefined, token, "DELETE");
  if (process.env.CHECK_REDIS) {
    assert.equal(cached(), "");
    console.log("redis: key removed after DELETE /me");
  }
  await request(2, "/session", 401, undefined, second);
  await request(2, "/login", 401, {
    email: user.email,
    password: user.password,
  });
  const fresh = await request(1, "/users", 201, user);
  assert.notEqual(fresh.id, first.id);
  const other = await login(user);
  assert.equal((await request(1, "/me", 200, undefined, other)).id, fresh.id);
  await request(1, "/me", 200, undefined, other, "DELETE");
  console.log("delete 200, old session 401, new user id verified");
});
