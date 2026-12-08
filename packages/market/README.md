# @poe2/market

Pure normalisation of the economy sources (poe.ninja, poe2scout, GGG's currency
exchange): league names, the divine/exalted rate per source, prices in
exalted with a confidence level, and item identity across sources.

The package reads no network, clock or database: every input is data a caller
fetched, with its fetch time.

## API

Inputs carry their fetch time: `Fetched<T>` is `{ data, fetchedAt }`, which a
`sources.fetch(...)` result already satisfies. Every source input may be left
out or passed as `undefined` (a failed fetch): that source reports
`missing: 'not-fetched'` and the others still count.

- `resolveLeague({ ninja, scout?, named? })`: poe.ninja's first league, or the
  one whose `name`, then `id`, equals `named` exactly. Returns the league and
  its name in each source (`poe2scout` is `null` when it does not list the
  league). Throws `UnknownLeagueError` (with `validNames`) for an unknown name.
- `divExRates({ league, ninjaCurrency?, scoutLeagues?, gggHour? })`: the
  exalted per divine of each source with the fetch time it came from, or why
  it is missing. `reference` is the first source in `referenceOrder` that has
  a rate (its `fetchedAt` is the fetch time, not the market time, and may be
  stale); `disagreements` lists the others further than `disagreement` from
  it. `currencyRates` is poe.ninja's Currency overview as exalted per unit
  (`exalted` is exactly 1; unusable lines, and repeats of an id after its
  first usable line, are named in `skipped`).
  - poe.ninja: its core, `exalted / divine` per primary currency.
  - poe2scout: the league's `divinePrice`, only when its base currency is
    exalted.
  - GGG: exalted traded over divines traded on the div/ex market of the hour
    (GGG's ratio fields are not read); the hour may hold one divine.

### Prices and confidence

Every price is in exalted for one unit, never rounded, with `rate` (the div/ex
it was converted with, or `null` when none was needed), a `confidence`
(`low`, `medium`, `high`) and the `basis` and `basisValue` it was judged on.
Each price function returns `{ rate, prices, unpriced }` or `{ missing }`:
every input line or item is in `prices` or in `unpriced` with a reason.

- `ninjaExchangePrices(overview, type)` and `ninjaUniquePrices(overview,
type)`: each overview is converted with its own core (overviews of one
  fetch can differ). Exchange confidence is on the exalted value traded,
  unique confidence on the listing count (one listing is low at any price).
  A null core is `missing: 'no-rates'`.
- `gggPrices(hour, league, rate)`: every item the league traded in the hour
  except exalted (the unit). An item with a market against divine is priced
  from it times `rate`; otherwise from its market against exalted (`rate:
null`); with neither it is `unpriced`. The divine item is priced from its
  own div/ex market, GGG's rate for the hour, not `rate`. Confidence is on the
  exalted value traded; one unit traded is low. A `rate` that is not a
  positive number throws a `RangeError`.
- `confidenceOf(basis, amount, { units?, thresholds? })`: the level for an
  amount, read from `MARKET_THRESHOLDS` or the thresholds given.

### Item identity

- `linkItems({ ninja, scout, gggPaths })`: one item per trade id (poe.ninja's
  `id` is poe2scout's `apiId`); its GGG `path` is poe2scout's
  `baseItemTypeId`, read from the input, never from a table. `sources` says
  which source lists it. `unmatched` names what one source has and another
  lacks: poe.ninja ids poe2scout does not list, poe2scout ids poe.ninja does
  not list, GGG paths no poe2scout item claims, poe2scout ids that come with
  no GGG path. A path claimed by two ids, or
  an id with two paths, is linked to nothing and listed in `conflicts`.
  poe2scout items with no `apiId` (uniques) are counted in
  `skippedWithoutId`. Every list is sorted.

## Thresholds

Every number a normalisation decision depends on is in `MARKET_THRESHOLDS`
(`src/thresholds.ts`); `readme.test.ts` checks each row below against it.

| threshold                     | value                     | meaning                                                                       |
| ----------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| `referenceOrder`              | poe-ninja, ggg, poe2scout | The first source with a div/ex rate is the reference.                         |
| `disagreement`                | 0.25                      | A source further than this fraction from the reference is flagged.            |
| `ninjaExchangeValueEx.medium` | 100                       | poe.ninja exchange line: exalted value traded from here is medium confidence. |
| `ninjaExchangeValueEx.high`   | 5000                      | ... from here it is high.                                                     |
| `ninjaUniqueListings.medium`  | 10                        | poe.ninja unique line: listings from here are medium confidence.              |
| `ninjaUniqueListings.high`    | 100                       | ... from here they are high.                                                  |
| `gggValueEx.medium`           | 700                       | GGG item: exalted value traded in the hour, from here medium.                 |
| `gggValueEx.high`             | 20000                     | ... from here high.                                                           |
