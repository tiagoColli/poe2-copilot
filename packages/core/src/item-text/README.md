# item-text

Turns the text the Path of Exile 2 client copies for an item into a typed item. It is a pure function: no network, no database, no game data, no clock.

```ts
import { parseItemText } from '@poe2/core'

const result = parseItemText(clipboardText)
if (result.ok) {
  result.item.mods // …
} else {
  result.error.code // 'not-an-item' | 'internal'
}
```

## The two copy formats

The client copies an item in two ways. Both are sections separated by `--------` lines.

- **Ctrl+C** (plain): every mod is a bare line, `Adds 5 to 82 Lightning Damage`.
- **Ctrl+Alt+C** (advanced): every mod has a header line before it, and every rolled number shows its range:

  ```
  { Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
  Adds 5(1-5) to 82(62-89) Lightning Damage
  ```

  Implicit, fractured, desecrated and crafted mods carry their source in the header (`{ Implicit Modifier }`, `{ Fractured Prefix Modifier … }`). An enchant has a header too in 0.5 copies: `{ Enhancement }` (an anoint) and `{ Corruption Enhancement — Life }` (a corruption stat, shown with its range); older copies write `(enchant)` on the line instead. Rune lines never get a header or a range; they end in `(rune)` or `(added rune)` in both formats. Source words can stack (`{ Fractured Crafted Suffix Modifier … }`): the source is the first of fractured, desecrated, crafted. The header words are the game client's own strings, so a new one is added to `mod-header.ts` from there, not from the items seen so far.

## API

`parseItemText(text, options?)` returns `{ ok: true, item }` or `{ ok: false, error }`. It never throws: text that is not an item gives `code: 'not-an-item'`, and an unexpected failure gives `code: 'internal'` with a message that holds no item text.

Before parsing, a leading byte order mark, CRLF or CR line endings, trailing spaces and tabs, and indentation common to every line (a copy pasted from a chat quote) are removed.

Options:

| Option      | Meaning                                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseTypes` | Base-type names to look for in the name line of a plain-copied magic item. The longest whole-word match wins; ties go to list order. Without it that base type is `{ resolved: false }`. |

## The result

`ParsedItem` is plain JSON (no classes, no dates), `readonly` throughout. Optional fields are left out, never `undefined`.

| Field                                                    | Holds                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                                                 | `'advanced'` when a mod header or a roll range is present; `'either'` when the item has no mods or only rune mods and enchant lines ending in `(enchant)` (both copies are the same); `'plain'` otherwise.                              |
| `itemClass`, `rarity`, `rarityText`, `name`, `baseType`  | The name plate. `rarity` is `'other'` for a rarity this parser does not know; `rarityText` keeps the word. `baseType` is `{ resolved: true, name }` or `{ resolved: false }`.                                                           |
| `properties`                                             | `Name: value` lines (and the property lines of a charm or flask, which have no name), with numeric `parts` and an `augmented` mark.                                                                                                     |
| `requirements`                                           | Level and attributes, with the `augmented` and `unmet` ones listed; anything else in `other`; the lines as copied in `lines`.                                                                                                           |
| `itemLevel`, `sockets`, `stack`, `note`, `grantedSkills` | Their sections. A granted skill is not a mod.                                                                                                                                                                                           |
| `flags`                                                  | `corrupted`, `twiceCorrupted` (only when the item says so, and then `corrupted` is set too), `unidentified` (with `unidentifiedTier`), `mirrored`, `sanctified`, `fractured`, `unmodifiable`, `cannotUse` ("You cannot use this item"). |
| `gem`                                                    | Gems only: `tags`, `level`, and every other gem section as text.                                                                                                                                                                        |
| `mods`                                                   | See below.                                                                                                                                                                                                                              |
| `description`, `flavourText`                             | Usage text (sections whose lines end in `.`; every section of a currency item) and a unique's flavour text.                                                                                                                             |
| `unparsedLines`                                          | Every line the parser could not place, with its section index and a reason, including a second item level, sockets, stack size or note section. Nothing is dropped.                                                                     |

Each mod:

```json
{
  "source": "explicit",
  "type": "suffix",
  "header": {
    "text": "{ Suffix Modifier \"of Radiance\" (Tier: 1) — Attack }",
    "kind": "suffix",
    "name": "of Radiance",
    "tier": 1,
    "tags": ["Attack"]
  },
  "text": "+57(41-60) to Accuracy Rating\n15% increased Light Radius",
  "template": "+# to Accuracy Rating\n#% increased Light Radius",
  "values": [
    { "value": 57, "range": { "from": 41, "to": 60 } },
    { "value": 15 }
  ],
  "lines": [
    {
      "text": "+57(41-60) to Accuracy Rating",
      "template": "+# to Accuracy Rating",
      "values": [{ "value": 57, "range": { "from": 41, "to": 60 } }]
    },
    {
      "text": "15% increased Light Radius",
      "template": "#% increased Light Radius",
      "values": [{ "value": 15 }]
    }
  ],
  "reminderText": []
}
```

The same line copied with Ctrl+C:

```json
{
  "source": "explicit",
  "text": "+57 to Accuracy Rating",
  "template": "+# to Accuracy Rating",
  "values": [{ "value": 57 }],
  "lines": [
    {
      "text": "+57 to Accuracy Rating",
      "template": "+# to Accuracy Rating",
      "values": [{ "value": 57 }]
    }
  ],
  "reminderText": []
}
```

- `source` comes from a line suffix (`(rune)` and `(added rune)` are both `rune`), else from the header (`Implicit Modifier` is `implicit`; `Enhancement` and `Corruption Enhancement` are `enchant`; else the first of the `Fractured`, `Desecrated` and `Crafted` words), else `explicit`. A `Unique Modifier` or `Vaal Unique Modifier` mod is `explicit` with `header.kind: 'unique'`. Each line keeps its own `suffix`.
- `header` has a `kind` (`prefix`, `suffix`, `implicit`, `unique` or `enchant`) and, when the header shows them, `sourcePrefix`, `name`, `tier`, `rank`, `level` (from `Lvl: N`, alone or after the tier or rank) and `tags`.
- `text` is the line as copied. `template` drops the source suffix and a trailing ` — Unscalable Value` (which sets `unscalable: true` on the line), and puts `#` for each number, keeping its sign and `%`.
- A value is signed as written, and a range is kept as written, even when reversed (`14(15-10)%` → `{ from: 15, to: 10 }`). A value without a range has none. A number in parentheses with no dash (`10(8)`, seen when corruption or the Verisium Anvil changed a fixed value) is that value's `original`, not a second value; the template still has one `#`.
- A line wholly in parentheses is reminder text of the mod before it.
- An unrevealed mod (`{ Prefix Modifier "Veiled" }` over the line `Desecrated Prefix`, or the same with `Suffix`) has `source: 'desecrated'` and `unrevealed: true`. Its `text` is the line as copied; it has no values.
- A header can end in a second dash part (`{ Unique Modifier — Damage, Elemental, Cold — 20% Increased }`, seen on a jewel with catalyst quality). That part is `header.note`, not a tag.

## Limits

- **Plain text has one mod per line.** Text alone cannot tell where a stat spans two lines; matching lines to stats is a later step that has the stat data.
- **Plain-text flavour.** In plain text an identified unique's flavour is its last section left over, when at least two sections without a source suffix are left (the mods and the flavour). A flavour whose every line ends in `.` lands in `description`, because usage text looks the same; the mods are kept either way.
- **Properties are placed by position.** A section before the first `Requires:` or `Item Level:` section, with no mod header and no source suffix, is properties, whatever its lines look like (a charm's `Lasts 1 Second`). So are the lines that follow `Stack Size:` in its section (`Limited to: 1`).
- **The 0.1 requirements block is not read.** Until 0.5 the client wrote requirements as a `Requirements:` line followed by `Level: 65` and `Int: 157`. Those lines land in `properties` and `requirements` stays empty; only the `Requires: Level 65, 157 Int` line is read.
- **A currency item's sections are all `description`**, its flavour included, except a section where every line is `Name: value`, which is properties (a soul core's `Body Armours: 40% increased …`).
- **Advanced text says what it cannot read.** A header-less line that is not a rune or enchant line, outside any header's group, goes to `unparsedLines`, and so does a header with no lines under it. In plain text such a line is a mod, because there is no way to tell.

## Purity

A lint block for this folder allows imports from `./` only and forbids `import()`, `fetch`, `process`, `require`, `Date`, `performance` and `Math.random` outside tests.

## Attribution

The section rules, line suffixes and header grammar follow [Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2) (MIT), whose test items are also this parser's reference items. No code was copied.
