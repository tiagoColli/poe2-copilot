-- Runs once, on an empty volume. After changing it, run `pnpm db:reset`.

CREATE DATABASE poe2_test;

\connect poe2_dev
CREATE EXTENSION IF NOT EXISTS vector;

\connect poe2_test
CREATE EXTENSION IF NOT EXISTS vector;
