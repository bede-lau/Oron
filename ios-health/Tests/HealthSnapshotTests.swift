import XCTest
@testable import OronHealth

final class HealthSnapshotTests: XCTestCase {
    func testHardwareEvidenceIsBoundedAndReportsOnlyObservedRecordingSources() {
        XCTAssertTrue(WatchEvidence(productTypes: [nil, "iPhone14,2", "Watch2,4"]).found)
        XCTAssertTrue(WatchEvidence(productTypes: ["watch10,2"]).found)
        XCTAssertFalse(WatchEvidence(productTypes: [nil, "smartwatch", "iPhone14,2", "WatchKit"]).found)
        XCTAssertEqual(WatchEvidence(productTypes: []).message, "No step samples were visible for this period.")
        let limited = WatchEvidence(productTypes: Array(repeating: "iPhone14,2", count: 50) + ["Watch2,4"])
        XCTAssertEqual(limited.count, 50)
        XCTAssertFalse(limited.found)
        XCTAssertTrue(limited.message.contains("50 visible step samples"))
    }

    func testReviewedWeekMatchesTheWebImportContract() throws {
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "reviewed-week", withExtension: "json"))
        let expected = try Data(contentsOf: file)
        let instant = try XCTUnwrap(ISO8601DateFormatter().date(from: "2025-03-31T00:15:00Z"))
        let zone = try XCTUnwrap(TimeZone(identifier: "Europe/London"))
        let week = try XCTUnwrap(StepWindow(at: instant, dayCount: 7, zone: zone))
        let counts: [Int?] = [nil, 0, 10, nil, 20, 30, 40]
        let days = zip(week.startDates, counts).map { StepDay(date: week.dayLabel($0.0), steps: $0.1) }
        let encoded = try JSONEncoder().encode(HealthSnapshot(at: instant, zone: zone, days: days))
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? NSDictionary)
        let contract = try XCTUnwrap(JSONSerialization.jsonObject(with: expected) as? NSDictionary)
        XCTAssertEqual(actual, contract)
    }

    func testSpringAndAutumnWindowsUseLocalDays() throws {
        for (stamp, hours) in [("2026-03-30T10:00:00Z", 23), ("2026-10-26T10:00:00Z", 25)] {
            let date = try XCTUnwrap(ISO8601DateFormatter().date(from: stamp))
            let window = try XCTUnwrap(StepWindow(at: date, dayCount: 1, zone: TimeZone(identifier: "Europe/London")!))
            XCTAssertEqual(window.range.duration, Double(hours * 3600))
        }
    }

    func testMissingIsExplicitNullAndZeroIsPreserved() throws {
        let day = StepDay(date: "2026-11-23", steps: nil)
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(day)) as? [String: Any])
        XCTAssertTrue(value["steps"] is NSNull)
        XCTAssertEqual(try JSONDecoder().decode(StepDay.self, from: JSONEncoder().encode(StepDay(date: day.date, steps: 0))).steps, 0)
    }

    func testWindowEndsBeforeTodayAndRejectsOtherDurations() throws {
        let date = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-25T02:00:00Z"))
        let zone = TimeZone(identifier: "America/Los_Angeles")!
        let week = try XCTUnwrap(StepWindow(at: date, dayCount: 7, zone: zone))
        XCTAssertEqual(week.startDates.map(week.dayLabel), (17...23).map { "2026-11-\($0)" })
        XCTAssertNil(StepWindow(at: date, dayCount: 8, zone: zone))
    }

    func testLocalFileMatchesReviewedTotalsAndCanBeCleared() throws {
        let reviewed = HealthSnapshot(at: Date(), zone: .gmt, days: [StepDay(date: "2026-11-23", steps: 123)])
        try LocalExport.save(reviewed)
        defer { try? LocalExport.remove() }
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Reviewed exports").appendingPathComponent(LocalExport.filename)
        XCTAssertEqual(try JSONDecoder().decode(HealthSnapshot.self, from: Data(contentsOf: url)), reviewed)
        XCTAssertEqual(try url.deletingLastPathComponent().resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        try LocalExport.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
}
