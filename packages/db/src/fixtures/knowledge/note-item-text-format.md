# PoE2 item-text format and how tools parse tiers and ranges

### Takeaway

PoE2 clipboard text is a set of sections separated by `--------`:

1. Name plate: `Item Class:`, `Rarity:`, name, base.
2. Properties.
3. Requirements.
4. Sockets / Item Level.
5. Implicit / rune / enchant sections.
6. Explicit mods.
7. Flags: Corrupted, Unidentified, Mirrored, Sanctified, and so on.

With Ctrl+Alt+C (Advanced Mod Descriptions), each mod is preceded by a header like `{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }`, and every number shows its range inline, as in `Adds 5(1-5) to 82(62-89) Lightning Damage`. Source tags are line suffixes: `(implicit)`, `(rune)`, `(added rune)`, `(enchant)`, `(desecrated)`, `(fractured)`, `(crafted)`.

### Cited Findings

- Real PoE2 rare example (EE2 test fixture), reproduced exactly:
  ```
  Item Class: Bows
  Rarity: Rare
  Oblivion Strike
  Rider Bow
  --------
  Physical Damage: 36-61
  Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)
  Critical Hit Chance: 5.00%
  Attacks per Second: 1.20
  --------
  Requires: Level 51, 103 (augmented) Dex
  --------
  Item Level: 80
  --------
  { Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
  Adds 5(1-5) to 82(62-89) Lightning Damage
  { Prefix Modifier "Scorching" (Tier: 5) — Damage, Elemental, Fire, Attack }
  Adds 27(20-30) to 36(31-46) Fire Damage
  { Prefix Modifier "Icy" (Tier: 8) — Damage, Elemental, Cold, Attack }
  Adds 9(6-9) to 13(10-15) Cold Damage
  { Suffix Modifier "of Radiance" (Tier: 1) — Attack }
  +57(41-60) to Accuracy Rating
  15% increased Light Radius
  ```
  — [renderer/specs/Parser/items.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/specs/Parser/items.ts)
- Other fixture lines show the tags:
  - `36% increased Physical Damage (rune)`
  - `Adds 54(37-55) to 94(63-94) Physical Damage (desecrated)`
  - `25(23-25)% increased Attack Speed (fractured)`
  - `+256(226-256) to Armour (desecrated)`
  - standalone `Corrupted` and `Unidentified` lines
    — [items.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/specs/Parser/items.ts)
- The header parser strips `{` `}`, splits on an em dash (U+2014), and reads the left part with the `MODIFIER_LINE` regex (type, quoted name, `(Tier: N)`) and the right part as tags. It handles "Fractured" and Eldritch implicit ranks. — [advanced-mod-desc.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/src/parser/advanced-mod-desc.ts)
- In PoE2 tiers count down: Tier 1 is the best (fixture: "of Radiance" T1 gives +41–60 Accuracy; "Icy" T8 is a low cold roll). EE2 enables filters by default for `tier <= 2`. — [items.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/specs/Parser/items.ts), [create-stat-filters.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/src/web/price-check/filters/create-stat-filters.ts)
- A requirements line can carry `(augmented)` (for example `103 (augmented) Dex`), and the elemental-damage line carries per-element tags `(fire)`, `(cold)` and `(lightning)`. — [items.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/specs/Parser/items.ts)
- When the character cannot use the item, a "You cannot use this item…" line appears in the first section, and EE2 moves the Item Class and Rarity lines into the next section. — [Parser.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/src/parser/Parser.ts)
- A magic item has one name line that holds its affixes and its base type. EE2 does not split it from the text: `magicBasetype()` tries every run of words in the line against its bundled item data and keeps the longest match (`normalizeName` in `Parser.ts` calls it). So the base type of a magic item cannot be read from the text alone. Read on 2026-12-04. — [magic-name.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/src/parser/magic-name.ts), [Parser.ts](https://github.com/Kvan7/Exiled-Exchange-2/blob/master/renderer/src/parser/Parser.ts)
- No official GGG spec for the copy format was found. A PoE1 forum post reports that GGG declined to change the advanced-description format for importers. — [forum](https://web.poecdn.com/forum/view-thread/3315670)

### Inferences

- Parse each number token `V(a-b)` with the regex `(-?\d+(?:\.\d+)?)\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)`. That gives the value and the tier range, so a roll percentile is `(V-a)/(b-a)`. For hybrid or "Adds X to Y" mods, average the two percentiles or use the trade site's averaged pseudo value. Then strip the ranges to get the canonical stat text and match it against `/api/trade2/data/stats` (replace numbers with `#`).
- Plain Ctrl+C text has no tier or range data, so the copilot should prefer Ctrl+Alt+C. EE2's hotkeys support both.
- With Ctrl+Alt+C the mod headers give the affix names, so a magic item's base type is what is left of the name line after they are removed. With plain Ctrl+C a parser needs a list of base-type names (trade2 `/data/items` has one).

### Gaps

- I did not extract the exact `MODIFIER_LINE` regex string from EE2's client strings. The `client_strings.js` path in the renderer was not located. The dataParser output is at `dataParser/output/en/client_strings.js`.
- Not verified: how "Unrevealed" (veiled/desecrated, pending reveal) mods appear in text. EE2 adds a `pseudo.pseudo_number_of_unrevealed_mods` filter for them.
