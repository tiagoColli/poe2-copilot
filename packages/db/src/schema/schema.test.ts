import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { migrationsFolder } from '../migrate.ts'
import { createTableSql, seedStatements } from '../test-fixture.ts'
import { gameVersions, leagues, rawObjects } from './index.ts'

async function ddl(table: Parameters<typeof createTableSql>[0]) {
  return (await createTableSql(table)).join('\n')
}

describe('game_versions and leagues', () => {
  test('game_versions has a unique version and a unique timestamptz released_at', async () => {
    const sql = await ddl(gameVersions)
    expect(sql).toMatch(/^CREATE TABLE "game_versions" \(/)
    expect(sql).toContain('"version" text NOT NULL')
    expect(sql).toContain('"released_at" timestamp with time zone NOT NULL')
    expect(sql).toMatch(/UNIQUE\("version"\)/)
    expect(sql).toMatch(/UNIQUE\("released_at"\)/)
  })

  test('game_versions marks a release date as estimated unless set otherwise', async () => {
    const sql = await ddl(gameVersions)
    expect(sql).toContain(
      '"released_at_estimated" boolean DEFAULT true NOT NULL',
    )
  })

  test('leagues has name, realm, nullable starts_at and ends_at, active not null, an optional game version, unique (name, realm)', async () => {
    const sql = await ddl(leagues)
    expect(sql).toContain('"name" text NOT NULL,')
    expect(sql).toContain('"realm" text NOT NULL,')
    expect(sql).toContain('"starts_at" timestamp with time zone,')
    expect(sql).toContain('"ends_at" timestamp with time zone,')
    expect(sql).toContain('"active" boolean NOT NULL,')
    expect(sql).toContain('"game_version_id" uuid,')
    expect(sql).toContain('"hardcore" boolean DEFAULT false NOT NULL,')
    expect(sql).toContain(
      '"starts_at_estimated" boolean DEFAULT true NOT NULL,',
    )
    expect(sql).toContain('"last_seen_at" timestamp with time zone,')
    expect(sql).toMatch(/UNIQUE\("name","realm"\)/)
    expect(sql).toMatch(
      /FOREIGN KEY \("game_version_id"\) REFERENCES "public"\."game_versions"\("id"\)/,
    )
    expect(sql).not.toMatch(/"(name|realm|active)"[^,\n]* DEFAULT/)
  })
})

describe('raw_objects', () => {
  test('raw_objects holds metadata only, with a nulls-not-distinct key on hash, source, dataset and label', async () => {
    const sql = await ddl(rawObjects)
    expect(sql).toMatch(/^CREATE TABLE "raw_objects" \(/)
    for (const column of [
      'hash',
      'source',
      'dataset',
      'content_type',
      'location',
    ]) {
      expect(sql).toContain(`"${column}" text NOT NULL`)
    }
    expect(sql).toContain('"label" text,')
    expect(sql).toContain('"size" integer NOT NULL')
    expect(sql).toContain('"stored_at" timestamp with time zone NOT NULL')
    expect(sql).toContain('"last_put_at" timestamp with time zone NOT NULL')
    expect(sql).not.toContain('bytea')
    expect(sql).toMatch(
      /UNIQUE NULLS NOT DISTINCT\("hash","source","dataset","label"\)/,
    )
  })
})

describe('reference data is never seeded by a migration', () => {
  test('seedStatements finds INSERT and COPY statements in any case', () => {
    const sql = [
      'CREATE TABLE "leagues" ("id" uuid);',
      '--> statement-breakpoint',
      'INSERT INTO "leagues" ("name") VALUES (\'Standard\');',
      "insert into game_versions (version) values ('0.4.0');",
      'COPY ref_mods FROM STDIN;',
    ].join('\n')
    expect(seedStatements(sql)).toEqual([
      'INSERT INTO "leagues" ("name") VALUES (\'Standard\')',
      "insert into game_versions (version) values ('0.4.0')",
      'COPY ref_mods FROM STDIN',
    ])
    expect(seedStatements('CREATE TABLE "x" ("id" uuid);')).toEqual([])
  })

  test.each([
    '-- Custom SQL migration file, put your code below! --\nINSERT INTO "leagues" VALUES (1);',
    '/* seed */ INSERT INTO "leagues" VALUES (1);',
    'WITH s AS (SELECT 1) INSERT INTO "leagues" SELECT * FROM s;',
    'DO $$ BEGIN INSERT INTO "leagues" VALUES (1); END $$;',
  ])(
    'seedStatements finds an insert behind a comment, a CTE or a DO block: %j',
    sql => {
      expect(seedStatements(sql)).toHaveLength(1)
    },
  )

  test.each([
    'CREATE TABLE "x" ("copy_count" integer, "insert_into" text);',
    '-- insert into leagues later\nCREATE TABLE "x" ("id" uuid);',
    '/* COPY ref_mods FROM STDIN */ CREATE TABLE "x" ("id" uuid);',
  ])('seedStatements ignores column names and comments: %j', sql => {
    expect(seedStatements(sql)).toEqual([])
  })

  test('no migration inserts rows', () => {
    const files = readdirSync(migrationsFolder).filter(f => f.endsWith('.sql'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const sql = readFileSync(join(migrationsFolder, file), 'utf8')
      expect(seedStatements(sql), file).toEqual([])
    }
  })
})
