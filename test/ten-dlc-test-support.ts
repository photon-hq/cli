/**
 * The country of a US brand's address, as the API returns it. Spread into an
 * address, since the public SDK's contract has no country yet and a literal
 * member would fail its type check.
 */
export const US_COUNTRY = { country: 'US' } as const
