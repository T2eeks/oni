const { writeFileSync } = require("node:fs");
const { randomBytes } = require("node:crypto");
writeFileSync(
  ".env",
  ["INTERNAL_KEY", "JWT_SECRET", "POSTGRES_PASSWORD"]
    .map((k) => k + "=" + randomBytes(32).toString("hex"))
    .join("\n") + "\n",
  { flag: "wx", mode: 0o600 },
);
