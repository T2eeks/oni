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
import {
  redis,
  loginKey,
  connectCache,
  saveSession,
  findSession,
} from "./cache";
const secret = env.JWT_SECRET!;
if (!secret) throw Error("Set JWT_SECRET");
class Refresh {
  @ApiProperty() @IsString() @Length(10, 2048) refreshToken!: string;
}
class Login {
  @ApiProperty() @IsEmail() @Length(3, 120) email!: string;
  @ApiProperty() @IsString() @Length(8, 100) password!: string;
}

function parse(token: string, kind: string) {
  try {
    const claims = jwt.verify(token, secret, {
      issuer: "oni",
      algorithms: ["HS256"],
    }) as jwt.JwtPayload;
    if (claims.kind !== kind || !claims.jti || !claims.sub) throw Error();
    return { id: claims.sub, session: "oni:session:" + claims.jti };
  } catch {
    throw new UnauthorizedException();
  }
}
async function issue(id: string) {
  const jti = randomUUID();
  const sign = (kind: string, expiresIn: number) =>
    jwt.sign({ sub: id, jti, kind }, secret, {
      expiresIn,
      issuer: "oni",
      algorithm: "HS256",
    });
  await saveSession("oni:session:" + jti, id, 86400);
  return {
    token: sign("access", 1800),
    refreshToken: sign("refresh", 86400),
    expiresIn: 1800,
  };
}
async function check(token: string, kind: string, consume = false) {
  const info = parse(token, kind);
  if ((await findSession(info.session, consume)) !== info.id)
    throw new UnauthorizedException();
  await call(account + "/internal/active", { id: info.id });
  return info;
}
@Controller()
class Auth {
  @Post("login") async login(@Body() data: Login) {
    const key = loginKey(data.email);
    const cached = await redis?.get(key);
    // даже при попадании в кэш пароль проверяется в account
    const { id } = await call(account + "/internal/verify", {
      ...data,
      cached: cached || undefined,
    });
    if (redis) {
      if (cached !== id) await redis.set(key, id, { EX: 1800 });
      console.log("login cache", cached === id ? "hit" : "miss");
    }
    return issue(id);
  }
  @Post("refresh") async refresh(@Body() data: Refresh) {
    const { id } = await check(data.refreshToken, "refresh", true);
    return issue(id);
  }
  @ApiBearerAuth() @Get("session") async session(
    @Headers("authorization") token: string,
  ) {
    if (!token?.startsWith("Bearer ")) throw new UnauthorizedException();
    const { id } = await check(token.slice(7), "access");
    return { id };
  }
  @ApiBearerAuth() @Delete("session") async logout(
    @Headers("authorization") token: string,
  ) {
    if (!token?.startsWith("Bearer ")) throw new UnauthorizedException();
    await check(token.slice(7), "access", true);
    return { revoked: true };
  }
}
connectCache().then(() => start(Auth, "auth", 3102));
