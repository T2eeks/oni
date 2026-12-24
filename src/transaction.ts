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
  HttpException,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
} from "@nestjs/swagger";
import { IsUUID, IsIn, IsInt, Min, Max, IsOptional } from "class-validator";
import { Kafka, logLevel } from "kafkajs";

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
};
const producer = env.KAFKA_BROKER
  ? new Kafka({
      brokers: [env.KAFKA_BROKER],
      clientId: "oni",
      logLevel: logLevel.ERROR,
    }).producer()
  : null;
// блокируем операцию, чтобы запрос и фоновая задача не выполнили её одновременно
async function processOne(id: string) {
  return atomic(async (q) => {
    const [op]: Row[] = await q(
      "select * from ledger.operations where id=$1 for update",
      [id],
    );
    if (op.state !== "pending") return op;
    const apply = (step: string, target: string) =>
      call(account + "/internal/entries", {
        id: target,
        operation: id,
        step,
        amount: op.amount,
      });
    try {
      await apply(op.kind === "deposit" ? "credit" : "debit", op.actor);
      op.state = "completed";
    } catch (e) {
      if (!(e instanceof HttpException) || e.getStatus() !== 422) throw e;
      op.state = "rejected";
    }
    if (op.kind === "transfer" && op.state === "completed") {
      try {
        await apply("credit", op.recipient!);
      } catch (e) {
        // при таймауте деньги могли уже поступить, поэтому возвращаем их только при 404
        if (!(e instanceof HttpException) || e.getStatus() !== 404) throw e;
        await apply("refund", op.actor);
        op.state = "compensated";
      }
    }
    await q("update ledger.operations set state=$2 where id=$1", [
      id,
      op.state,
    ]);
    await q("insert into ledger.outbox(id,state) values ($1,$2)", [
      id,
      op.state,
    ]);
    return op;
  });
}
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    for (const { id } of await query(
      "select id from ledger.operations where state='pending' order by created_at limit 25",
    )) {
      try {
        await processOne(id);
      } catch (e) {
        console.warn("retry pending", id);
      }
    }
    if (producer) {
      const events = await query(
        "select id,state from ledger.outbox where not sent limit 50",
      );
      for (const event of events) {
        await producer.send({
          topic: "oni.operations",
          messages: [{ key: event.id, value: JSON.stringify(event) }],
        });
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
  @Post() async submit(
    @Headers("authorization") token: string,
    @Body() data: Operation,
  ) {
    const actor = await owner(token);
    const target = data.recipient?.toLowerCase() || null;
    if ((data.kind === "transfer") !== Boolean(target) || target === actor)
      throw new BadRequestException("Проверьте получателя");
    const [op]: Row[] = await query(
      "insert into ledger.operations(actor,request_id,kind,amount,recipient) values($1,$2,$3,$4,$5) on conflict(actor,request_id) do update set request_id=excluded.request_id returning *",
      [actor, data.requestId, data.kind, data.amount, target],
    );
    if (
      op.kind !== data.kind ||
      op.amount !== data.amount ||
      op.recipient !== target
    )
      throw new ConflictException("Ключ уже использован для другой операции");
    return processOne(op.id);
  }
}
async function main() {
  await connect("transaction");
  if (producer) await producer.connect();
  await start(Transaction, "transaction", 3103);
  setInterval(tick, 1500).unref();
}
main();
