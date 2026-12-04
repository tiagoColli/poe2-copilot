---
name: price-check
description: PoE2 price-check specialist. Loaded by the poe2 router; not for direct use.
allowed-tools: mcp__poe2__ping
---

# price-check

Not built yet: this skill only checks that the `poe2` server answers.

## Answers

One specific item pasted or described, with mods.

## Does not answer

- Currency exchange rates, market trends, value of a currency or bulk item: `economy`.
- A character, passives, skills, gear, PoB code: `build-coach`.
- Add or correct a fact in our KB: `kb-update`.

## Tools

`ping` on the `poe2` server (`mcp__poe2__ping`), until real tools exist.

## Trusted sources

- trade site search
- our price-check history

## Freshness

Show the `at` time the tool returns, as "checked at" followed by that time.

## Steps

1. Call `ping` with message `price-check`.
2. Reply "price-check is not built yet." and show `at` as "checked at" followed by that time.
3. If the call fails, say the `poe2` server can't be reached. Never answer from memory.
