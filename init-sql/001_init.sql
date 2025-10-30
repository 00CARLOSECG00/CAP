-- Postgres schema for CAP demo
CREATE TABLE IF NOT EXISTS availability_test (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT NOW()
);


