import XCTest
@testable import OronHealth

final class HealthSnapshotTests: XCTestCase {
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

