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

## Thresholds

Every number a normalisation decision depends on is in `MARKET_THRESHOLDS`
(`src/thresholds.ts`); `readme.test.ts` checks each row below against it.

| threshold        | value                     | meaning                                                            |
| ---------------- | ------------------------- | ------------------------------------------------------------------ |
| `referenceOrder` | poe-ninja, ggg, poe2scout | The first source with a div/ex rate is the reference.              |
| `disagreement`   | 0.25                      | A source further than this fraction from the reference is flagged. |
