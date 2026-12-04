---
name: build-coach
description: PoE2 build-coach specialist. Loaded by the poe2 router; not for direct use.
allowed-tools: mcp__poe2__ping
---

# build-coach

Not built yet: this skill only checks that the `poe2` server answers.

## Answers

A character, passives, skills, gear, PoB code.

## Does not answer

- Currency exchange rates, market trends, value of a currency or bulk item: `economy`.
- One specific item pasted or described, with mods: `price-check`.
- Add or correct a fact in our KB: `kb-update`.

## Tools

`ping` on the `poe2` server (`mcp__poe2__ping`), until real tools exist.

## Trusted sources

- PoB code
- patch notes
- KB

## Freshness

Show the `at` time the tool returns, as "checked at" followed by that time.

## Steps

1. Call `ping` with message `build-coach`.
2. Reply "build-coach is not built yet." and show `at` as "checked at" followed by that time.
3. If the call fails, say the `poe2` server can't be reached. Never answer from memory.
