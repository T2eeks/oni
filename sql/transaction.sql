CREATE SCHEMA IF NOT EXISTS ledger;
CREATE TABLE IF NOT EXISTS ledger.operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid NOT NULL, request_id uuid NOT NULL, recipient uuid,
 kind text NOT NULL CHECK(kind IN ('deposit','withdraw','transfer')),
 amount integer NOT NULL CHECK(amount>0),
 state text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(actor,request_id)
);
CREATE INDEX IF NOT EXISTS by_recipient ON ledger.operations(recipient,created_at);
CREATE TABLE IF NOT EXISTS ledger.outbox (
 id uuid PRIMARY KEY REFERENCES ledger.operations(id),
 state text NOT NULL, sent boolean NOT NULL DEFAULT false
);
