# Offline place-name index

This directory contains a compact exact-name index generated from the official GeoNames `cities15000` extract. It includes only each populated-place row's primary `name` and `asciiname`; it excludes alternate names, coordinates, population, timezone, and administrative fields. The index is evidence that a normalized name occurs in this public dataset, not proof that a phrase refers to a place or not a person.

## Source and attribution

- Source archive: <https://download.geonames.org/export/dump/cities15000.zip>
- Source readme: <https://download.geonames.org/export/dump/readme.txt>
- License: Creative Commons Attribution 4.0 International (CC BY 4.0), <https://creativecommons.org/licenses/by/4.0/>
- Attribution: GeoNames, <https://www.geonames.org/>
- Archive SHA-256 for the checked-in snapshot: `4791f2ff95b6788322ca8c5ff990189d43674532c96c502156d8ef1956cc112c`
- Snapshot's latest feature modification date: `2026-10-28`

See `manifest.json` for source archive and extracted TSV hashes, included columns, normalization, and row/name counts. The source readme describes `cities15000` as cities with population over 15,000 or capitals, about 25,000 records. GeoNames provides data as-is without warranty of accuracy, timeliness, or completeness.

## Regeneration

Download the official archive, extract its TSV, then run the generator from the repository root:

```sh
curl -fsSLo /tmp/cities15000.zip https://download.geonames.org/export/dump/cities15000.zip
unzip -p /tmp/cities15000.zip cities15000.txt > /tmp/cities15000.txt
node site/scripts/generate-offline-place-names.mjs --input /tmp/cities15000.txt --archive /tmp/cities15000.zip
```

The generator writes sorted, deduplicated, normalized exact names to `names.generated.ts` and records provenance in `manifest.json`. It is deterministic for identical TSV/archive bytes. No data is fetched at application runtime.

## Matching

`index.ts` exports `hasOfflinePlaceName(value)`. It normalizes with NFKC, strips combining marks, lowercases, maps underscore and apostrophe variants, and collapses whitespace before exact whole-name lookup. It does not do fuzzy matching or substring checks. Dataset membership is only a possible-place signal; caller-side intent checks and private-context collision safeguards must remain in place.
