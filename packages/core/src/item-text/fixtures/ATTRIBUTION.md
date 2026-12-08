# Fixture sources

Each fixture's first line labels it with the game patch and where the text
comes from.

## `ee2/`

The item texts in `ee2/` are copied byte for byte from the test items of
[Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2)
(`renderer/specs/Parser/items.ts`, commit `a8db4674`), used under the MIT
License below, Copyright (c) 2020 Alexander Drozdov.

Each label names the latest EE2 commit that touched the item, its date, and
the game patch that was live on that date as an upper bound.

## `0.5.5/`

Item texts that players pasted into public GitHub issues while patch 0.5 was
live, copied byte for byte from the issue body (line endings set to LF). The
issue text carries no license; each file is a short factual copy of game
output, credited to its issue. Each label names the issue, the day it was
opened, and the patch that was live on that day: `0.5.0` before 2026-09-04,
`0.5.5` from then on.

| File | Issue |
| --- | --- |
| `charm-no-quality.advanced` | [Kvan7/Exiled-Exchange-2#1051](https://github.com/Kvan7/Exiled-Exchange-2/issues/1051) |
| `currency-alloy.either` | [Sidekick-Poe/Sidekick#1148](https://github.com/Sidekick-Poe/Sidekick/issues/1148) |
| `currency-ducat.either` | [Sidekick-Poe/Sidekick#1187](https://github.com/Sidekick-Poe/Sidekick/issues/1187) |
| `currency-stack.either` | [Sidekick-Poe/Sidekick#1415](https://github.com/Sidekick-Poe/Sidekick/issues/1415) |
| `magic-tablet.advanced` | [Kvan7/Exiled-Exchange-2#1071](https://github.com/Kvan7/Exiled-Exchange-2/issues/1071) |
| `rare-amulet-enhancement-fractured-crafted.advanced` | [Kvan7/Exiled-Exchange-2#956](https://github.com/Kvan7/Exiled-Exchange-2/issues/956) |
| `rare-body-armour-corruption-enhancement.advanced` | [Kvan7/Exiled-Exchange-2#929](https://github.com/Kvan7/Exiled-Exchange-2/issues/929) |
| `rare-body-armour.advanced` | [Kvan7/Exiled-Exchange-2#1053](https://github.com/Kvan7/Exiled-Exchange-2/issues/1053) |
| `rare-boots-fractured.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2321](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2321) |
| `rare-bow-unmet.advanced` | [Kvan7/Exiled-Exchange-2#1054](https://github.com/Kvan7/Exiled-Exchange-2/issues/1054) |
| `rare-gloves-desecrated-corrupted.advanced` | [Kvan7/Exiled-Exchange-2#1058](https://github.com/Kvan7/Exiled-Exchange-2/issues/1058) |
| `rare-ring-crafted.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2060](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2060) |
| `rare-tablet-corrupted.advanced` | [Kvan7/Exiled-Exchange-2#1068](https://github.com/Kvan7/Exiled-Exchange-2/issues/1068) |
| `rare-tablet-note.advanced` | [Kvan7/Exiled-Exchange-2#1067](https://github.com/Kvan7/Exiled-Exchange-2/issues/1067) |
| `rare-tablet.advanced` | [Kvan7/Exiled-Exchange-2#1070](https://github.com/Kvan7/Exiled-Exchange-2/issues/1070) |
| `rare-wand.advanced` | [Kvan7/Exiled-Exchange-2#1066](https://github.com/Kvan7/Exiled-Exchange-2/issues/1066) |
| `soul-core.either` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2531](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2531) |
| `unique-gloves-original-values.advanced` | [Kvan7/Exiled-Exchange-2#974](https://github.com/Kvan7/Exiled-Exchange-2/issues/974) |
| `unique-helmet.advanced` | [Kvan7/Exiled-Exchange-2#1049](https://github.com/Kvan7/Exiled-Exchange-2/issues/1049) |
| `unique-jewel-quality.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2546](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2546) |
| `unique-jewel-veiled.advanced` | [Kvan7/Exiled-Exchange-2#1060](https://github.com/Kvan7/Exiled-Exchange-2/issues/1060) |
| `unique-mace.plain` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2406](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2406) |
| `unique-sceptre-corrupted.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2344](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2344) |
| `unique-shield-corrupted.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2117](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2117) |
| `unique-shield-runes.plain` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#1967](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/1967) |
| `unique-spear.advanced` | [Kvan7/Exiled-Exchange-2#1075](https://github.com/Kvan7/Exiled-Exchange-2/issues/1075) |
| `unique-talisman.advanced` | [PathOfBuildingCommunity/PathOfBuilding-PoE2#2112](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/issues/2112) |

## `0.1/`

Plain (Ctrl+C) copies from patch 0.1, copied byte for byte from the `items/`
folder of
[poe2-item-canvas-renderer](https://github.com/marconett/poe2-item-canvas-renderer)
(commit `3fdf14be`, 2025-01-18), used under the MIT License below,
Copyright (c) 2025 Marco Nett. Each label names the file it comes from.

Patch 0.1 wrote requirements as a `Requirements:` block, which the parser
does not read (see the README limits); these fixtures pin that.

## `synthetic/`

`cannot-use-rare-item.advanced` is made by hand from `ee2/rare-item`: the
`You cannot use this item` line is placed where EE2's parser expects it, and
the Dex requirement is marked `(unmet)`. No full real copy of such an item
was found. It stands in until a real copy replaces it.

`negative-lines-ring.advanced` is made by hand from `0.5.5/rare-ring-crafted`:
the explicit mods are replaced by a Lightning Resistance line, a negative
`-15 to maximum Life`, a negative `-10% to Cold Resistance` and a lone
`+12% to Chaos Resistance`. No copy of an item with a negative line or a lone
chaos resistance line was found. It stands in until a real copy replaces it.

## MIT License

The `ee2/` and `0.1/` texts are used under this license, each with the
copyright line given in its section above.

> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
