# price-estimate

Turns a search's listings into a price range, a confidence and sale advice, in exalted. Two pure functions: no network, no database, no clock (time comes from the `now` argument and each listing's `indexedAt`).

```ts
import { adviseSale, estimatePrice } from '@poe2/core'

const estimate = estimatePrice(search, rates, new Date())
if (estimate.ok) {
  estimate.quickSell // p25, exalted
  estimate.patient // median, exalted
}
const advice = adviseSale(estimate) // { code, price?, reason }
```

## API

- `estimatePrice(search, rates, now, options?)` takes a `ListingSearch`, the `CurrencyRates` (the exalted value of one unit of each currency) and `now`. It returns an `EstimateResult`. It throws `RangeError` for an invalid `now`, an invalid `indexedAt` on any listing, or an invalid option.
- `adviseSale(result, options?)` takes an estimate and returns a `SaleAdvice`.
- `DEFAULT_ESTIMATE_OPTIONS` and `DEFAULT_ADVICE_OPTIONS` are the defaults below. Every option is optional and merged over them.

## The rule, step by step

1. **Price in exalted.** `exalted` is always 1 (a listed `exalted` rate is ignored). Any other currency needs an own, finite rate above 0, else the listing is excluded as `unknown-currency`. A `null` price, an amount that is not finite or not above 0, or a price in exalted that is not finite or not above 0 (an overflow or underflow of `amount × rate`), is excluded as `no-price`. Prices are never rounded; the caller rounds for display.
2. **One per seller.** Listings are grouped by `seller.account` exactly as written. The cheapest in exalted is kept (ties by listing `id`); the rest are excluded as `same-seller`. The kept listings are sorted by price, then `id`, so the input order never matters.
3. **Flag suspected bait.** From the cheapest up, a listing is flagged when its price is below `flagRatio` times the median of every listing above it. The first listing that is not flagged stops the scan, and at most a third of the listings are flagged.
4. **Prices.** Nearest-rank percentiles, so each price is a real asking price: `quickSell` is the p25 and `patient` the median of the unflagged listings. When anything was flagged, `withFlagged` holds the same two prices over all kept listings.
5. **No estimate.** `ok: false` comes from the first of these checks, in order:
   - `no-listings` when the search has no listings;
   - `no-rates` when `rates` has no entries, even when every listing is priced in exalted (converting only those would drop the expensive end);
   - `no-listings` when every listing was excluded in step 1;
   - `too-few-listings` when fewer than `minListings` unflagged listings are left after step 3.

   The counts, `used` and `flagged` are still returned, and `withFlagged` when something was flagged and all kept listings reach `minListings`.

6. **Confidence.** Starts from the number of listings used (`few-listings` below `highListings`), then drops one level (never below low) for each weak signal, adding its reason: `thin-market`, `old-listings` (median age of the used listings), `not-instant-buyout`.

## Options

| option              | default | meaning                                                                      |
| ------------------- | ------- | ---------------------------------------------------------------------------- |
| `flagRatio`         | 0.5     | a listing is bait when below this fraction of the median of those above it   |
| `minListings`       | 3       | fewest unflagged listings that make an estimate                              |
| `mediumListings`    | 5       | listings used for medium confidence                                          |
| `highListings`      | 10      | listings used for high confidence                                            |
| `thinMarketTotal`   | 20      | a search total below this lowers the confidence                              |
| `maxMedianAgeHours` | 24      | a median age of the used listings above this lowers the confidence           |
| `minConfidence`     | medium  | advice below this confidence is `cannot-tell`                                |
| `minWorthExalted`   | 1       | a patient price below this is `not-worth-listing`                            |
| `waitGain`          | 0.25    | waiting must beat the quick-sell price by this fraction to be worth the wait |

## The result

`EstimateResult` is `readonly` throughout, and optional fields are left out, never `undefined`.

- `ok: true`: `quickSell`, `patient`, `withFlagged?`, `confidence { level, reasons }`, `used`, `flagged`, `counts`.
- `ok: false`: `reason { code, message }` (`no-listings`, `too-few-listings`, `no-rates`), `withFlagged?`, `used`, `flagged`, `counts`.
- `used` lists the unflagged listings kept, cheapest first, with their exalted price. `flagged` lists the bait with the median it was compared with.
- `counts`: `fetched`, `total` (the search's total, or `fetched` when that is smaller or not a number), `used`, `flagged`, and `excluded` by reason (all three keys always present).

## The advice

First matching rule wins. `withFlagged` is never used.

| #   | Condition                              | Code                | Price     |
| --- | -------------------------------------- | ------------------- | --------- |
| 1   | no estimate                            | `cannot-tell`       |           |
| 2   | `patient` < `minWorthExalted`          | `not-worth-listing` |           |
| 3   | confidence below `minConfidence`       | `cannot-tell`       |           |
| 4   | `patient / quickSell - 1` < `waitGain` | `sell-now`          | quickSell |
| 5   | otherwise                              | `list-and-wait`     | patient   |

## Limits

- The median is the median of the cheap end of the market (the cheapest listings of `total`), not of the whole market.
- A steep clean market can flag its cheapest real listing (`10, 22, 25, 30, 35, 40` flags the 10).
- With three or four listings, p25 is the cheapest one.
- At most a third is flagged, so a bigger bait cluster leaves bait in the main estimate (seven listings at 1 among 15).
- `maxMedianAgeHours` must stay below the search's listing-age window, or `old-listings` never fires.
- Exact account match: two accounts that differ only in case are two sellers.

## Purity

An ESLint block bans I/O, the clock and randomness in this folder: it may import only its own files and the listing types in `../trade/`. Test files are exempt.
