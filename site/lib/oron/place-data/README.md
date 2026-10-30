# Offline place-name indexes

This directory contains two compact exact-name indexes from GeoNames. The original `names.generated.ts` index contains primary names and ASCII spellings from `cities15000`. The separate `native-names.generated.ts` index adds selected native-script alternate names for the same populated-place feature set. Both are possible-place evidence only: a match does not prove that a phrase refers to a place, distinguish homonyms, or establish that a name is not a person.

## Source, attribution, and license

Both extracts are from GeoNames and are licensed under Creative Commons Attribution 4.0 International (CC BY 4.0). GeoNames attribution and the license link are required; the generated indexes are filtered adaptations of the source data.

- GeoNames: <https://www.geonames.org/>
- Data readme: <https://download.geonames.org/export/dump/readme.txt>
- License: <https://creativecommons.org/licenses/by/4.0/>
- City archive: <https://download.geonames.org/export/dump/cities15000.zip>
- Alternate-name archive: <https://download.geonames.org/export/dump/alternateNamesV2.zip>
- Country language data: <https://download.geonames.org/export/dump/countryInfo.txt>

### Original exact-name index

`manifest.json` records the archive and TSV hashes, included columns, normalization, and counts for the `cities15000` index. It contains each populated-place row's `name` and `asciiname`, without coordinates, population, timezone, or administrative fields. Its latest feature modification date is 2026-10-28. The GeoNames readme describes `cities15000` as places with population over 15,000 or capitals, about 25,000 records. GeoNames provides data as-is without warranty of accuracy, timeliness, or completeness.

### Native-script index snapshot

`native-manifest.json` records provenance for the second index. The 2026-10-30 snapshot contains 19,120 exact aliases from 34,193 `P` features. The latest city-feature modification date in the joined city extract is 2026-10-28; this is not a claim about the last modification date of each alternate-name record.

The generator streams `alternateNamesV2.txt` and retains only rows joined by `geonameid` to a `P` feature in `cities15000`. An alias must have a valid language tag and no pseudo-language code. Nonshort aliases are included when preferred or when their language base code appears in that feature's GeoNames `countryInfo.txt` declared-language list. This is a declared list, not a claim about a country's legally official languages. Short aliases have a narrower rule: the language must be in that list, the name must contain at least two Unicode letters, and the normalized spelling must map to exactly one feature ID among the filtered city aliases. Colloquial and historic names are excluded. Every Unicode letter in an included name must be outside the Latin script.

The generator parses year, month and day precision in common numeric `from`/`to` forms. A start within the as-of period is eligible, and a name ending within the as-of period remains active through that period. Earlier ends, future starts, and unrecognized nonempty period values are excluded. The index preserves the source name, language tag, alternate-name ID, matching GeoNames feature IDs and whether the retained alias is short. Country codes and language lists are used only while generating and are not shipped in the index. The index contains no coordinates, population, country, or administrative data.

For this snapshot, 19,252,732 alternate-name rows were streamed; 491,064 rows joined to the included city features. After other filters, 2,229 source rows were preferred and 18,546 matched a declared country language (these counts overlap); 19,378 eligible source rows produced 19,120 unique aliases. The short-name gate accepted 61 aliases and rejected 4 ambiguous candidates. The filters excluded 53 ended names, 2 future or unrecognized starts, and 1 unrecognized end period. The generated TypeScript data is 2,794,531 bytes. Source-file and archive SHA-256 hashes are:

| Source | Bytes | SHA-256 |
| --- | ---: | --- |
| `cities15000.zip` | 3,364,651 | `c89ba6601c29c98a717ef8ad021cdebe47f0de3f1c2ebe0a66f5fe7d60cdc352` |
| `cities15000.txt` | 8,544,863 | `dd200e5a20eac24577bdf169debd68cdbdf554dbb559d1135c1fc37c2eadcea3` |
| `alternateNamesV2.zip` | 205,170,688 | `296abd79a20616cb63bfc923fe788ef4113fd8f02a74a0da9ffeb030a63f2180` |
| `alternateNamesV2.txt` | 787,104,427 | `183fed6d470dc0423a6ce7935b20cbce9e2853d77b3b94b33e1407c340559f21` |
| `countryInfo.txt` | 32,115 | `5c710efde90ee4cca15001c9f6a97ae7a74c7020b365504913ddc3afeb6d3671` |

These are bounded to GeoNames' `cities15000` selection and aliases present in this snapshot. They miss smaller places and variants absent from GeoNames. Even locally declared-language names can be ambiguous or refer to a person; short-name uniqueness only applies within the filtered city subset. Caller-side pre-search consent, private-context safeguards and source-grounded confirmation remain required.

## Regeneration

Run from the Site source checkout root. The original index and native-script index use separate generators and outputs.

```sh
curl -fsSLo /tmp/cities15000.zip https://download.geonames.org/export/dump/cities15000.zip
unzip -p /tmp/cities15000.zip cities15000.txt > /tmp/cities15000.txt
node scripts/generate-offline-place-names.mjs --input /tmp/cities15000.txt --archive /tmp/cities15000.zip

curl -fsSLo /tmp/alternateNamesV2.zip https://download.geonames.org/export/dump/alternateNamesV2.zip
unzip -p /tmp/alternateNamesV2.zip alternateNamesV2.txt > /tmp/alternateNamesV2.txt
curl -fsSLo /tmp/countryInfo.txt https://download.geonames.org/export/dump/countryInfo.txt
node scripts/generate-offline-native-place-names.mjs \
  --cities /tmp/cities15000.txt \
  --alternate-names /tmp/alternateNamesV2.txt \
  --country-info /tmp/countryInfo.txt \
  --cities-archive /tmp/cities15000.zip \
  --alternate-names-archive /tmp/alternateNamesV2.zip \
  --as-of YYYY-MM-DD
```

Replace `YYYY-MM-DD` with the intended as-of date so the period filters and manifest are reproducible. The native generator sorts and deduplicates deterministically for identical inputs and as-of date. It writes only `native-names.generated.ts` and `native-manifest.json`; the source TSVs are streamed and are not fetched at application runtime.

## Matching and normalization

`index.ts` exports `hasOfflinePlaceName(value)` for the original names. It strips combining marks before exact lookup. `native-index.ts` exports `findOfflineNativePlaceNames(value)` and `hasOfflineNativePlaceName(value)` for the native-script index; the former returns matching language and source provenance. Native lookup uses NFC/NFKC, lowercasing, whitespace and punctuation normalization while preserving combining marks. Both indexes require an exact full-name match and do not use fuzzy or substring matching. Keep caller-side intent checks and private-context collision safeguards in place.
