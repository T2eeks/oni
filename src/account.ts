import { redis, loginKey, connectCache } from "./cache";
import { connect, query, atomic, start, guard, owner } from "./base";
import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Headers,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiProperty,
  ApiExcludeEndpoint,
} from "@nestjs/swagger";
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  IsUUID,
  IsInt,
  Min,
  Max,
  IsIn,
  Matches,
} from "class-validator";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const derive = promisify(scrypt);
class Credentials {
  @ApiProperty() @IsEmail() @Length(3, 120) email!: string;
  @ApiProperty() @IsString() @Length(8, 100) password!: string;
}
class Register extends Credentials {
  @ApiProperty() @Length(1, 48) @Matches(/\S/) name!: string;
}
class Name {
  @ApiProperty() @Length(1, 48) @Matches(/\S/) name!: string;
}
class Lookup extends Credentials {
  @IsOptional() @IsUUID() cached?: string;
}
class Identity {
  @IsUUID() id!: string;
}
class Entry {
  @IsUUID() operation!: string;
  @IsUUID() id!: string;
  @IsInt() @Min(1) @Max(100000000) amount!: number;
  @IsIn(["debit", "credit", "refund"]) step!: "debit" | "credit" | "refund";
}
const fields = "id,name,email,balance";
@Controller()
class Account {
  @Post("users") async create(@Body() data: Register) {
    const salt = randomBytes(16).toString("hex");
    const hash = ((await derive(data.password, salt, 64)) as Buffer).toString(
      "hex",
    );
    const [row] = await query(
      "insert into account.users(email,name,password_hash) values($1,$2,$3) on conflict(email) do nothing returning " +
        fields,
      [data.email.toLowerCase(), data.name.trim(), salt + ":" + hash],
    );
    if (!row) throw new ConflictException("Адрес уже занят");
    return row;
  }
  @ApiExcludeEndpoint() @Post("internal/verify") async verify(
    @Headers("x-internal-key") key: string,
    @Body() data: Lookup,
  ) {
    guard(key);
    const email = data.email.toLowerCase();
    let row = data.cached
      ? (
          await query(
            "select id,password_hash from account.users where id=$1 and email=$2",
            [data.cached, email],
          )
        )[0]
      : null;
    if (!row)
      [row] = await query(
        "select id,password_hash from account.users where email=$1",
        [email],
      );
    const [salt, hash] = (row?.password_hash || "absent:").split(":");
    const result = (await derive(data.password, salt, 64)) as Buffer;
    if (!row || !timingSafeEqual(result, Buffer.from(hash, "hex")))
      throw new UnauthorizedException();
    return { id: row.id };
  }
  @ApiExcludeEndpoint() @Post("internal/active") async active(
    @Headers("x-internal-key") key: string,
    @Body() user: Identity,
  ) {
    guard(key);
    if (
      !(await query("select 1 from account.users where id=$1", [user.id]))
        .length
    )
      throw new UnauthorizedException();
    return { active: true };
  }
  @ApiBearerAuth() @Delete("me") async remove(
    @Headers("authorization") token: string,
  ) {
    const id = await owner(token);
    return atomic(async (q) => {
      const [user] = await q(
        "select email,balance from account.users where id=$1 for update",
        [id],
      );
      if (!user) throw new NotFoundException();
      if (
        BigInt(user.balance) !== 0n ||
        (
          await q("select 1 from account.entries where user_id=$1 limit 1", [
            id,
          ])
        ).length
      )
        throw new ConflictException(
          "Удалять можно только пустые счета без проводок",
        );
      if (redis) await redis.del(loginKey(user.email));
      await q("delete from account.users where id=$1", [id]);
      return { deleted: true };
    });
  }
  @ApiBearerAuth() @Get("me") async profile(
    @Headers("authorization") token: string,
  ) {
    const [user] = await query(
      "select " + fields + " from account.users where id=$1",
      [await owner(token)],
    );
    if (!user) throw new NotFoundException();
    return user;
  }
  @ApiBearerAuth() @Patch("me") async rename(
    @Headers("authorization") token: string,
    @Body() data: Name,
  ) {
    return (
      await query(
        "update account.users set name=$2 where id=$1 returning " + fields,
        [await owner(token), data.name.trim()],
      )
    )[0];
  }
  // если проводка уже есть, баланс второй раз не меняем
  @ApiExcludeEndpoint() @Post("internal/entries") async apply(
    @Headers("x-internal-key") key: string,
    @Body() e: Entry,
  ) {
    guard(key);
    return atomic(async (q) => {
      const [user] = await q(
        "select balance from account.users where id=$1 for update",
        [e.id],
      );
      if (!user) throw new NotFoundException("Счёт не найден");
      const delta = e.step === "debit" ? -e.amount : e.amount;
      const saved = await q(
        "insert into account.entries values($1,$2,$3,$4) on conflict do nothing returning operation",
        [e.operation, e.step, e.id, delta],
      );
      if (!saved.length) return { applied: false };
      if (BigInt(user.balance) + BigInt(delta) < 0n)
        throw new UnprocessableEntityException("Недостаточно средств");
      await q("update account.users set balance=balance+$2 where id=$1", [
        e.id,
        delta,
      ]);
      return { applied: true };
    });
  }
}
Promise.all([connect("account"), connectCache()]).then(() =>
  start(Account, "account", 3101),
);
