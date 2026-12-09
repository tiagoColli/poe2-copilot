# item-compare

Sets two parsed items side by side: which mods and properties they share, how far apart the numbers are, and a few totals per item. Pure functions: no network, no database, no clock. It describes the difference; it never says which item is better.

```ts
import { compareItems, parseItemText } from '@poe2/core'

const first = parseItemText(firstText)
const second = parseItemText(secondText)
if (first.ok && second.ok) {
  const comparison = compareItems(first.item, second.item)
  comparison.mods.both // shared mods, with second − first
  comparison.first.totals // life, resistances, DPS … of the first item
}
```

## API

- `compareItems(first, second)` takes two `ParsedItem` and returns an `ItemComparison`. The inputs are never changed.
- `itemTotals(item)` returns the totals of one item.
- `modKey(template)` returns the key two mod lines are paired by.

## How lines are paired

- **Key.** A mod line is paired by its template with the `+` or `-` before a number dropped: `+#% to Cold Resistance` and `-#% to Cold Resistance` are one key, `#% to Cold Resistance`. The wording stays: `#% reduced Attack Speed` and `#% increased Attack Speed` are two keys. The dash of a `#-#` range is not a sign and stays.
- **Summing.** Every line of an item with one key becomes one total: its values added position by position (an implicit and an explicit line, a rune and a mod, two explicit lines). `parts` keeps each source line with its source and its `gameTier` (the tier the game prints for the mod, where a lower number is a better roll; `null` when the line has none). The current value of a line is used, never its original value or range.
- **Difference.** For a key on both items, `difference` is second − first for each position. The rest are listed as `onlyFirst` and `onlySecond`. Classes are not looked at: a bow and a spear are paired on what they share and `sameClass` says whether they differ (`null` when an item has no class).
- **Unrevealed mods** (a veiled jewel) are counted per side in `unrevealed` and not paired.
- **Order.** `both` follows the order of the first item; the other lists follow their own item.

## Properties

A property is paired by its name (`Armour`, `Evasion Rating`, `Attacks per Second`, `Physical Damage`). The game writes the elements of a weapon as `Fire Damage: 47-92 (fire)` for one element and `Elemental Damage: 27-36 (fire), 9-13 (cold)` for several, so damage of an element is paired per tag (`fire`, `cold`, `lightning`) whichever way it is written. A damage value is a range with its average; any other value is a number. Two rows with one key on one item are added; a row whose value cannot be read is `null`. A property with no name (a charm's `Lasts 3.40 (augmented) Seconds`) is keyed by its text with each number as `#`, `(augmented)` dropped and a trailing `s` dropped from the word right after a number (both items get the same rule, so `5 Chaos` is `# Chao` on each), so `Lasts 1 Second` and `Lasts 3.40 (augmented) Seconds` are one key, `Lasts # Second`.

## Totals

| Key                                     | Counts toward           | Times   |
| --------------------------------------- | ----------------------- | ------- |
| `#% to Fire Resistance`                 | elemental resistance    | ×1      |
| `#% to Cold Resistance`                 | elemental resistance    | ×1      |
| `#% to Lightning Resistance`            | elemental resistance    | ×1      |
| `#% to Chaos Resistance`                | chaos resistance        | ×1      |
| `#% to all Elemental Resistances`       | elemental resistance    | ×3      |
| `#% to Fire and Cold Resistances`       | elemental               | ×1 each |
| `#% to Fire and Lightning Resistances`  | elemental               | ×1 each |
| `#% to Fire and Chaos Resistances`      | elemental and chaos     | ×1 each |
| `#% to Cold and Fire Resistances`       | elemental               | ×1 each |
| `#% to Cold and Lightning Resistances`  | elemental               | ×1 each |
| `#% to Cold and Chaos Resistances`      | elemental and chaos     | ×1 each |
| `#% to Lightning and Fire Resistances`  | elemental               | ×1 each |
| `#% to Lightning and Cold Resistances`  | elemental               | ×1 each |
| `#% to Lightning and Chaos Resistances` | elemental and chaos     | ×1 each |
| `#% to Chaos and Fire Resistances`      | chaos and elemental     | ×1 each |
| `#% to Chaos and Cold Resistances`      | chaos and elemental     | ×1 each |
| `#% to Chaos and Lightning Resistances` | chaos and elemental     | ×1 each |
| `# to maximum Life`                     | life                    | ×1      |
| `# to maximum Mana`                     | mana                    | ×1      |
| `# to maximum Energy Shield`            | energy shield from mods | ×1      |

- Only these exact keys count: `#% to Maximum Fire Resistance`, `#% increased maximum Life` and `Minions have …` lines add nothing. Values keep their sign.
- **DPS** is the average of the `Physical Damage` property, and of the three element tags, times `Attacks per Second`. It comes from properties only, because the game already counts local mods in them. Without `Attacks per Second` `dps` is `null`. Chaos damage is not counted. Element damage counts only with its element tag, which the game has written since 0.5: a 0.1 copy tags it `(augmented)`, so its elemental DPS is 0.
- **Energy shield** is kept apart: `fromMods` is the sum of the flat `# to maximum Energy Shield` lines, `property` the `Energy Shield` property of the item (`null` when it has none). The two are never added.

## Rounding

Every computed number is rounded to two decimals, and `-0` is `0`, so `1.27 − 1.20` is `0.07`. A number that is not finite (a line with hundreds of digits) is read as `0`.

## Not compared

Whether an item is an upgrade for a character, prices, requirements, sockets, flags, reminder text, chaos damage, percent life or energy shield, and armour or evasion totals.
