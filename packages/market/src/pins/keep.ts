import { DIVINE_PATH, EXALTED_PATH } from '../rates.ts'

export const PIN_LEAGUE = 'Forbidden Rites'
export const PIN_HOUR = 1796673600
export const PIN_HOUR_FILE = 'ggg/hour-1796673600.json'

export const LISTING_CURRENCIES = [
  'aug',
  'transmute',
  'exalted',
  'regal',
  'chaos',
  'vaal',
  'alch',
  'divine',
  'annul',
  'mirror',
]

/** The Fragments lines the pin keeps; `ravens-reflection` is one poe2scout does not list. */
export const PIN_FRAGMENT_IDS = [
  'azmeri-reliquary-key',
  'breachlord-sac',
  'call-of-the-shadows',
  'ancient-crisis-fragment',
  'cowardly-fate',
  'deadly-fate',
  'faded-crisis-fragment',
  'kulemaks-invitation',
  'origin-cradle',
  'ravens-reflection',
]

/** Talismans: a poe2scout category poe.ninja has no overview for, and no GGG path. */
const PIN_TALISMAN_IDS = ['bear-talisman', 'primate-talisman', 'stag-talisman']

/**
 * Trade ids the pins keep. A test may call an id absent from a pin only when
 * it is in this list: otherwise the trim, not the source, may have cut it.
 */
export const PIN_IDS = [
  ...LISTING_CURRENCIES,
  ...PIN_FRAGMENT_IDS,
  ...PIN_TALISMAN_IDS,
]

/** GGG paths of the `PIN_IDS` poe2scout lists, plus an item on the exalted market only. */
export const PIN_ITEM_PATHS = [
  'Metadata/Items/Currency/CurrencyAddModToMagic',
  'Metadata/Items/Currency/CurrencyUpgradeToMagic',
  EXALTED_PATH,
  'Metadata/Items/Currency/CurrencyUpgradeMagicToRare',
  'Metadata/Items/Currency/CurrencyRerollRare',
  'Metadata/Items/Currency/CurrencyCorrupt',
  'Metadata/Items/Currency/CurrencyUpgradeToRare',
  DIVINE_PATH,
  'Metadata/Items/Currency/CurrencyRemoveMod',
  'Metadata/Items/Currency/CurrencyDuplicate',
  'Metadata/Items/MapFragments/VaultKeyAzmeriSpirits',
  'Metadata/Items/Currency/Breach/BreachPinnacleKey',
  'Metadata/Items/Pinnacle/RitualPinnacleEffigyPiece',
  'Metadata/Items/Pinnacle/BurningMonolithKey1',
  'Metadata/Items/Ultimatum/TrialmasterKey1',
  'Metadata/Items/Ultimatum/TrialmasterKey2',
  'Metadata/Items/Pinnacle/BurningMonolithKey2',
  'Metadata/Items/Currency/Abyss/AbyssPinnacleKey',
  'Metadata/Items/Pinnacle/MothersoulEgg',
  'Metadata/Items/Currency/DistilledEmotion3',
]

/** A path GGG trades and poe2scout does not list. */
export const UNLISTED_PATH = 'Metadata/Items/SoulCores/IdolHawk'

/** Paths on no divine or exalted market. */
export const NO_UNIT_MARKET_PATHS = [
  'Metadata/Items/SoulCores/CarvedTenacity',
  'Metadata/Items/SoulCores/RuneOfTheAncients12',
]

/** Paths whose every market the GGG pin keeps, not only the ones against divine or exalted. */
export const WHOLE_MARKET_PATHS = [UNLISTED_PATH, ...NO_UNIT_MARKET_PATHS]

/** Every GGG path the pins keep; an absence is asserted only for these. */
export const PIN_PATHS = [...PIN_ITEM_PATHS, ...WHOLE_MARKET_PATHS]
