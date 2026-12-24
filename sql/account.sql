CREATE SCHEMA IF NOT EXISTS account;
CREATE TABLE IF NOT EXISTS account.users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text UNIQUE NOT NULL, name text NOT NULL, password_hash text NOT NULL,
 balance bigint NOT NULL DEFAULT 0 CHECK(balance >= 0)
);
CREATE TABLE IF NOT EXISTS account.entries (
 operation uuid NOT NULL, step text NOT NULL,
 user_id uuid REFERENCES account.users(id) NOT NULL,
 delta bigint NOT NULL, PRIMARY KEY(operation,step)
);

CREATE TABLE IF NOT EXISTS account.receipts (
 operation uuid NOT NULL, step text NOT NULL,
 status text NOT NULL, PRIMARY KEY(operation,step)
);
