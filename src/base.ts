import "reflect-metadata";
import {
  Controller,
  Get,
  Module,
  Type,
  ValidationPipe,
  UnauthorizedException,
  ServiceUnavailableException,
  HttpException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

export const env = process.env;
export const internal = env.INTERNAL_KEY;
if (!internal) throw Error("Set INTERNAL_KEY");
export function guard(key: string) {
  if (key !== internal) throw new UnauthorizedException();
}
type Query = (sql: string, args?: any[]) => Promise<any[]>;
let pool: Pool | undefined;
let local: PGlite | undefined;
export let query: Query;
export async function connect(service: string) {
  const schema = readFileSync("sql/" + service + ".sql", "utf8");
  if (env.DATABASE_URL) {
    pool = new Pool({ connectionString: env.DATABASE_URL });
    query = async (s, a) => (await pool!.query(s, a)).rows;
    await pool.query(schema);
  } else {
    local = new PGlite(env.DATA_DIR ? env.DATA_DIR + "/" + service : undefined);
    query = async (s, a) => (await local!.query(s, a)).rows;
    await local.exec(schema);
  }
}
export async function atomic<T>(fn: (q: Query) => Promise<T>) {
  if (local)
    return local.transaction((tx) =>
      fn(async (s, a) => (await tx.query(s, a)).rows),
    );
  const c = await pool!.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(async (s, a) => (await c.query(s, a)).rows);
    await c.query("COMMIT");
    return result;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}
export const account = env.ACCOUNT_URL || "http://127.0.0.1:3101";
export const auth = env.AUTH_URL || "http://127.0.0.1:3102";
export async function call(url: string, body?: object, token?: string) {
  let r: Response;
  try {
    r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        "x-internal-key": internal!,
        authorization: token || "",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4500),
    });
  } catch {
    throw new ServiceUnavailableException("Сервис временно недоступен");
  }
  if (!r.ok) throw new HttpException(await r.json(), r.status);
  return r.json() as Promise<any>;
}
export async function owner(token: string) {
  return (await call(auth + "/session", undefined, token)).id as string;
}
export async function start(controller: Type, service: string, port: number) {
  @Controller()
  class Health {
    @Get("health") async status() {
      if (query) await query("select 1");
      return { service, status: "ok" };
    }
  }
  @Module({ controllers: [controller, Health] })
  class App {}
  const app = await NestFactory.create<
    import("@nestjs/platform-express").NestExpressApplication
  >(App, { logger: ["error", "warn"] });
  app.enableCors({
    origin: ["http://127.0.0.1:3102", "http://localhost:3102"],
  });
  if (service === "auth") app.useStaticAssets("public");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  const config = new DocumentBuilder()
    .setTitle("ONI / " + service)
    .setVersion("1.0")
    .addBearerAuth()
    .build();
  SwaggerModule.setup("docs", app, SwaggerModule.createDocument(app, config));
  await app.listen(Number(env.PORT || port), env.HOST || "127.0.0.1");
  console.log(service + " listening on " + (env.PORT || port));
}
