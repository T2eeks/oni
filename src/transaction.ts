import {
  account,
  query,
  atomic,
  call,
  owner,
  env,
  connect,
  start,
} from "./base";
import {
  Controller,
  Get,
  Post,
  Headers,
  Body,
  BadRequestException,
  ConflictException,
  Param,
  ParseUUIDPipe,
  NotFoundException,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
} from "@nestjs/swagger";
import { IsUUID, IsIn, IsInt, Min, Max, IsOptional } from "class-validator";
import { broker, Step, Result, Command } from "./broker";
import { setTimeout as pause } from "node:timers/promises";

class Operation {
  @ApiProperty() @IsUUID() requestId!: string;
  @ApiProperty({ enum: ["deposit", "withdraw", "transfer"] })
  @IsIn(["deposit", "withdraw", "transfer"])
  kind!: "deposit" | "withdraw" | "transfer";
  @ApiProperty({ description: "Копейки" })
  @IsInt()
  @Min(1)
  @Max(100000000)
  amount!: number;
  @ApiPropertyOptional() @IsOptional() @IsUUID() recipient?: string;
}
type Row = {
  id: string;
  actor: string;
  kind: Operation["kind"];
  amount: number;
  recipient: string | null;
  state: string;
  step: Step;
};

let publish: Awaited<ReturnType<typeof broker>>;
async function advance(result: Result) {
  await atomic(async (q) => {
    const [op]: Row[] = await q(
      "select * from ledger.operations where id=$1 for update",
      [result.operation],
    );
    // подтверждение предыдущего шага могло прийти повторно
    if (!op || op.state !== "pending" || op.step !== result.step) return;
    let state = "completed";
    let next: Step | undefined;
    if (op.step === "refund") {
      if (result.status !== "ok") throw Error("Не выполнен возврат");
      state = "compensated";
    } else if (result.status !== "ok") {
      if (op.kind === "transfer" && op.step === "credit") next = "refund";
      else state = "rejected";
    } else if (op.kind === "transfer" && op.step === "debit") next = "credit";
    if (next) {
      await q("update ledger.operations set step=$2,sent_at=null where id=$1", [
        op.id,
        next,
      ]);
    } else {
      await q("update ledger.operations set state=$2 where id=$1", [
        op.id,
        state,
      ]);
      await q("insert into ledger.outbox(id,state) values ($1,$2)", [
        op.id,
        state,
      ]);
    }
  });
}
async function dispatch(op: Row) {
  const command: Command = {
    operation: op.id,
    step: op.step,
    amount: op.amount,
    id: op.step === "credit" && op.recipient ? op.recipient : op.actor,
  };
  if (publish) {
    await publish("TransactionSaved", op.id, command);
    await query(
      "update ledger.operations set sent_at=now() where id=$1 and step=$2 and state='pending'",
      [op.id, op.step],
    );
  } else {
    await advance(await call(account + "/internal/entries", command));
  }
}
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const pending = await query(
      "select * from ledger.operations where state='pending' and (sent_at is null or sent_at < now()-interval '30 seconds') order by created_at limit 25",
    );
    for (const op of pending) {
      try {
        await dispatch(op);
      } catch (e) {
        console.error("ошибка отправки", op.id, e);
      }
    }
    if (publish) {
      for (const event of await query(
        "select id,state from ledger.outbox where not sent limit 50",
      )) {
        await publish("oni.operations", event.id, event);
        await query("update ledger.outbox set sent=true where id=$1", [
          event.id,
        ]);
      }
    }
  } catch (e) {
    console.error(e);
  } finally {
    busy = false;
  }
}
@ApiBearerAuth()
@Controller("operations")
class Transaction {
  @Get() async history(@Headers("authorization") token: string) {
    return query(
      "select * from ledger.operations where actor=$1 or (recipient=$1 and state='completed') order by created_at desc limit 50",
      [await owner(token)],
    );
  }
  @Get(":id") async get(
    @Headers("authorization") token: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const [row] = await query(
      "select * from ledger.operations where id=$1 and (actor=$2 or (recipient=$2 and state='completed'))",
      [id, await owner(token)],
    );
    if (!row) throw new NotFoundException();
    return row;
  }
  @Post() async submit(
    @Headers("authorization") token: string,
    @Body() data: Operation,
  ) {
    const actor = await owner(token);
    const target = data.recipient?.toLowerCase() || null;
    if ((data.kind === "transfer") !== Boolean(target) || target === actor)
      throw new BadRequestException("Проверьте получателя");
    const [op]: Row[] = await query(
      "insert into ledger.operations(actor,request_id,kind,amount,recipient,step) values($1,$2,$3,$4,$5,$6) on conflict(actor,request_id) do update set request_id=excluded.request_id returning *",
      [
        actor,
        data.requestId,
        data.kind,
        data.amount,
        target,
        data.kind === "deposit" ? "credit" : "debit",
      ],
    );
    if (
      op.kind !== data.kind ||
      op.amount !== data.amount ||
      op.recipient !== target
    )
      throw new ConflictException("Ключ уже использован для другой операции");
    if (op.state !== "pending") return op;
    void tick();
    // при задержке брокера клиент получит pending и сможет запросить статус
    const until = Date.now() + 4500;
    let current = op;
    while (current.state === "pending" && Date.now() < until) {
      await pause(60);
      [current] = await query("select * from ledger.operations where id=$1", [
        op.id,
      ]);
    }
    return current;
  }
}
async function main() {
  await connect("transaction");
  publish = await broker<Result>("transaction", "BalanceChanged", advance);
  await start(Transaction, "transaction", 3103);
  setInterval(tick, 150).unref();
}
main();
