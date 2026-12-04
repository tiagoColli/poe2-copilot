---
name: router
description: Entry point for every Path of Exile 2 (PoE2, poe2) player question — currency and market prices, pricing an item, a character or build (classes like Monk, Witch, Ranger; passives, skill gems, gear; a Path of Building / PoB code, pasted or not), or adding a fact to the knowledge base. Load this before anything else, including before reading files or asking for missing input. Not for work on this repo's code.
allowed-tools: Skill
---

# router

Use only this file and the Skill tool. Do not read files or run commands.

| Subject     | Covers                                                                   | Sources it will use                        |
| ----------- | ------------------------------------------------------------------------ | ------------------------------------------ |
| economy     | currency exchange rates, market trends, value of a currency or bulk item | poe2scout (live), trade site exchange      |
| price-check | one specific item pasted or described, with mods                         | trade site search, our price-check history |
| build-coach | a character, passives, skills, gear, PoB code                            | PoB code, patch notes, KB                  |
| kb-update   | add or correct a fact in our KB                                          | KB                                         |

1. Pick the subject from the table. For two subjects, pick the main one and name the other.
2. Say the subject and the sources it will use, in one line.
3. Load the specialist with the Skill tool: `poe2:<subject>`.
4. A PoE2 question no subject in the table covers: say no specialist owns it yet, and load nothing.
