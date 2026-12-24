import { Kafka, logLevel } from "kafkajs";
import { env } from "./base";
export type Step = "debit" | "credit" | "refund";
export type Command = {
  operation: string;
  id: string;
  step: Step;
  amount: number;
};
export type Result = {
  operation: string;
  step: Step;
  status: "ok" | "missing" | "insufficient";
};
export async function broker<T>(
  service: string,
  topic: string,
  receive: (
    data: T,
    publish: (topic: string, key: string, data: object) => Promise<void>,
  ) => Promise<void>,
) {
  if (!env.KAFKA_BROKER) return null;
  const kafka = new Kafka({
    brokers: [env.KAFKA_BROKER],
    clientId: service,
    logLevel: logLevel.ERROR,
    retry: { retries: 12 },
  });
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.createTopics({
      waitForLeaders: true,
      topics: ["TransactionSaved", "BalanceChanged", "oni.operations"].map(
        (topic) => ({ topic, numPartitions: 1, replicationFactor: 1 }),
      ),
    });
  } finally {
    await admin.disconnect();
  }
  const producer = kafka.producer();
  await producer.connect();
  const publish = async (topic: string, key: string, data: object) => {
    await producer.send({
      topic,
      messages: [{ key, value: JSON.stringify(data) }],
    });
  };
  const consumer = kafka.consumer({ groupId: service + "-consumer" });
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) throw new Error("Пустое событие");
      await receive(JSON.parse(message.value.toString()), publish);
    },
  });
  return publish;
}
