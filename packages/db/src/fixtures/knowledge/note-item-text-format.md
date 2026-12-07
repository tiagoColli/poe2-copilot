# Example note: reading a tagged item text

### Takeaway

An example item text is a set of sections separated by `--------`:

1. Name plate: class, rarity, name, base.
2. Properties.
3. Modifiers, each with an optional tag such as `(rune)` or `(crafted)`.

Each number may carry its range inline, as in `Adds 5(1-5) to 8(6-9) Example Damage`.

### Cited Findings

- A synthetic example, written for this fixture:
  ```
  Item Class: Example Bows
  Rarity: Rare
  Example Strike
  Example Bow
  --------
  # not a heading: this line is inside a code block
  Adds 5(1-5) to 8(6-9) Example Damage
  +12(10-15) to Example Rating (rune)
  ```
- Tags are line suffixes:
  - `10% increased Example Speed (crafted)`
  - `+20 to Example Armour (rune)`

### Inferences

- Parse each number token `V(a-b)` to get the value and its range, then strip the ranges to get the stat text.
- A text without ranges gives no roll quality.

### Gaps

- Not checked: how hidden modifiers appear in the text.
