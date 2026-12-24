import { call, start, env, account } from "./base";
import {
  Controller,
  Post,
  Get,
  Headers,
  Body,
  UnauthorizedException,
  Delete,
} from "@nestjs/common";
import { ApiProperty, ApiBearerAuth } from "@nestjs/swagger";
import { IsEmail, Length, IsString } from "class-validator";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { createClient } from "redis";

const secret = env.JWT_SECRET!;
if (!secret) throw Error("Set JWT_SECRET");
const redis = env.REDIS_URL
  ? createClient({ url: env.REDIS_URL, disableOfflineQueue: true })
  : null;
const sessionIds = new Set<string>();
class Login {
  @ApiProperty() @IsEmail() @Length(3, 120) email!: string;
  @ApiProperty() @IsString() @Length(8, 100) password!: string;
}
@Controller()
class Auth {
  @Post("login") async login(@Body() data: Login) {
    const { id } = await call(account + "/internal/verify", data);
    const jti = randomUUID();
    const token = jwt.sign({ sub: id, jti }, secret, {
      expiresIn: 1800,
      issuer: "oni",
      algorithm: "HS256",
    });
    if (redis) await redis.set("oni:" + jti, id, { EX: 1800 });
    else {
      sessionIds.add(jti);
      setTimeout(() => sessionIds.delete(jti), 1800000).unref();
    }
    return { token, expiresIn: 1800 };
  }
  @ApiBearerAuth() @Get("session") async session(
    @Headers("authorization") token: string,
  ) {
    let info: jwt.JwtPayload;
    try {
      if (!token.startsWith("Bearer ")) throw Error();
      info = jwt.verify(token.slice(7), secret, {
        issuer: "oni",
        algorithms: ["HS256"],
      }) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException();
    }
    const valid = redis
      ? (await redis.get("oni:" + info.jti)) === info.sub
      : sessionIds.has(info.jti!);
    if (!valid) throw new UnauthorizedException();
    return { id: info.sub, session: info.jti! };
  }
  @ApiBearerAuth() @Delete("session") async logout(
    @Headers("authorization") token: string,
  ) {
    const { session } = await this.session(token);
    if (redis) await redis.del("oni:" + session);
    else sessionIds.delete(session);
    return { revoked: true };
  }
}
async function main() {
  if (redis) {
    redis.on("error", (e) => console.error(e.message));
    await redis.connect();
  }
  await start(Auth, "auth", 3102);
}
main();
