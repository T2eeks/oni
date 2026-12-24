const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const env = {
  ...process.env,
  JWT_SECRET: randomBytes(32).toString("hex"),
  INTERNAL_KEY: randomBytes(32).toString("hex"),
};
const servers = ["account", "auth", "transaction"].map((name) =>
  spawn(process.execPath, ["dist/" + name + ".js"], { env, stdio: "inherit" }),
);
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of servers) child.kill();
  process.exitCode = code;
}
servers.forEach((child) => child.on("exit", () => stop(1)));
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
if (process.argv.includes("--test")) {
  const test = spawn(process.execPath, ["--test", "test/wallet.test.cjs"], {
    env,
    stdio: "inherit",
  });
  test.on("exit", (code) => stop(code ?? 1));
} else
  console.log(
    "Кошелёк: http://127.0.0.1:3102/ | Swagger: http://127.0.0.1:3101/docs | :3102/docs | :3103/docs",
  );
