CREATE TABLE task_checkpoints (
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  task_id text,
  revision integer NOT NULL,
  content jsonb NOT NULL,
  PRIMARY KEY (account_id, task_id)
);
--> statement-breakpoint
CREATE TABLE device_locks (
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  device_id uuid REFERENCES devices(id) ON DELETE CASCADE,
  task_id text NOT NULL,
  PRIMARY KEY (account_id, device_id)
);
