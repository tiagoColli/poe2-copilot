---
name: economy
description: PoE2 economy specialist. Loaded by the poe2 router; not for direct use.
allowed-tools: mcp__poe2__ping
---

# economy

Not built yet: this skill only checks that the `poe2` server answers.

## Answers

Currency exchange rates, market trends, value of a currency or bulk item.

## Does not answer

- One specific item pasted or described, with mods: `price-check`.
- A character, passives, skills, gear, PoB code: `build-coach`.
- Add or correct a fact in our KB: `kb-update`.

## Tools

`ping` on the `poe2` server (`mcp__poe2__ping`), until real tools exist.

## Trusted sources

- poe2scout (live)
- trade site exchange

## Freshness

Show the `at` time the tool returns, as "checked at" followed by that time.

## Steps

1. Call `ping` with message `economy`.
2. Reply "economy is not built yet." and show `at` as "checked at" followed by that time.
3. If the call fails, say the `poe2` server can't be reached. Never answer from memory.
