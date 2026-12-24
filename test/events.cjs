const assert = require("node:assert/strict");
const fs = require("node:fs");
function lines(file) {
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x));
}
const commands = lines("commands"),
  replies = lines("replies"),
  events = lines("events");
assert.equal(commands.length, 8);
assert.equal(replies.length, 8);
assert.equal(new Set(events.map((e) => e.id)).size, 5);
assert.equal(new Set(commands.map((c) => c.operation + c.step)).size, 8);
console.log("TransactionSaved -> BalanceChanged");
for (const c of commands) {
  const result = replies.find(
    (r) => r.operation === c.operation && r.step === c.step,
  );
  assert.ok(result);
  const final = events.find((e) => e.id === c.operation);
  assert.ok(final);
  console.log(
    c.operation.slice(0, 8),
    c.step,
    c.amount,
    result.status,
    final.state,
  );
}
assert.deepEqual(replies.map((r) => r.status).sort(), [
  "insufficient",
  "missing",
  ...Array(6).fill("ok"),
]);
assert.deepEqual(events.map((e) => e.state).sort(), [
  "compensated",
  "completed",
  "completed",
  "completed",
  "rejected",
]);
