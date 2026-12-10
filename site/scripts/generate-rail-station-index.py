"""Refresh Oron's station code/label index from the DfT's open NaPTAN 910 feed."""

from collections import defaultdict
from datetime import datetime, timezone
from io import BytesIO
import json
from pathlib import Path
import re
from urllib.request import urlopen
from xml.etree import ElementTree


SOURCE = "https://naptan.api.dft.gov.uk/v1/access-nodes?dataFormat=xml&atcoAreaCodes=910"
SITE = Path(__file__).resolve().parent.parent
INDEX = SITE / "lib" / "oron" / "rail-stations-gb.json"
NAMESPACES = {"n": "http://www.naptan.org.uk/"}
MAX_FEED_BYTES = 35_000_000


def read_station_names(payload):
    names = defaultdict(set)
    for _, element in ElementTree.iterparse(BytesIO(payload), events=("end",)):
        if element.tag != "{http://www.naptan.org.uk/}StopPoint":
            continue
        rail = element.find(".//n:AnnotatedRailRef", NAMESPACES)
        if rail is not None and element.get("Status", "active") == "active":
            code = rail.findtext("n:CrsRef", "", NAMESPACES).strip()
            label = " ".join(rail.findtext("n:StationName", "", NAMESPACES).split())
            label = label.removesuffix(" Rail Station")
            if re.fullmatch("[A-Z]{3}", code) and 1 <= len(label) <= 100:
                names[code].add(label)
        element.clear()
    return names


def main():
    with urlopen(SOURCE, timeout=30) as response:
        if response.geturl() != SOURCE or response.status != 200:
            raise ValueError("The DfT station feed redirected or returned an unexpected response.")
        payload = response.read(MAX_FEED_BYTES + 1)
    if len(payload) > MAX_FEED_BYTES or b"<!DOCTYPE" in payload.upper():
        raise ValueError("Unexpected DfT station feed.")
    names = read_station_names(payload)
    stations = {code: next(iter(labels)) for code, labels in names.items() if len(labels) == 1}
    coverage_checks = {"KGX", "EDB", "BRI", "CDF", "NCL", "GLC"}
    if not 2500 <= len(stations) <= 4000 or not coverage_checks <= stations.keys():
        raise ValueError("The DfT feed does not contain a complete station index.")
    result = {"retrievedOn": datetime.now(timezone.utc).date().isoformat(), "stations": stations}
    INDEX.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Indexed {len(stations)} stations and withheld {len(names) - len(stations)} ambiguous codes.")


if __name__ == "__main__":
    main()
