// для теста запускаем сервисы с пустой базой
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: pause } = require("node:timers/promises");
const { mkdirSync } = require("node:fs");
async function run() {
  const key = () => require("node:crypto").randomBytes(32).toString("hex");
  const secrets = { JWT_SECRET: key(), INTERNAL_KEY: key() };
  const services = ["account", "auth", "transaction"].map((name) =>
    spawn(process.execPath, ["dist/" + name + ".js"], {
      stdio: "inherit",
      env: {
        ...process.env,
        DATABASE_URL: "",
        REDIS_URL: "",
        KAFKA_BROKER: "",
        ...secrets,
        DATA_DIR: "",
      },
    }),
  );
  let browser;
  try {
    for (const i of [1, 2, 3]) {
      for (let j = 0; j < 90; j++) {
        try {
          if ((await fetch("http://127.0.0.1:310" + i + "/health")).ok) break;
        } catch {}
        await pause(500);
      }
    }
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
    });
    const page = await browser.newPage({
      viewport: { width: 1080, height: 840 },
      deviceScaleFactor: 1.5,
    });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => console.error(err.message));
    await page.goto("http://127.0.0.1:3102");
    const wait = async (s) =>
      page.getByText(s, { exact: true }).first().waitFor();
    const balances = async (a, b) => {
      for (const [id, value] of [
        ["a", a],
        ["b", b],
      ])
        assert.equal(
          (await page.locator("#" + id).innerText()).replace(/\D/g, ""),
          String(value),
        );
    };
    mkdirSync("screens", { recursive: true });
    const shot = async (n) =>
      page.locator("main").screenshot({ path: "screens/" + n + ".png" });
    await wait("Начислено 100 учебных рублей.");
    await balances(10000, "000");
    await shot("start");
    await page.locator("#send").click();
    await wait("Исполнено");
    await balances(7500, 2500);
    await shot("transfer");
    await page.selectOption("#kind", "missing");
    await page.fill("#amount", "12");
    await page.locator("#send").click();
    await wait("Возврат средств");
    await balances(7500, 2500);
    await shot("refund");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await shot("mobile");
    console.log("Browser: deposit, transfer, refund, narrow layout OK");
  } finally {
    await browser?.close();
    services.forEach((s) => s.kill());
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
