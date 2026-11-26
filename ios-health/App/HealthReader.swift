import Foundation
import HealthKit

struct StepReader {
    private let store = HKHealthStore()
    private let stepType = HKQuantityType(.stepCount)

    func read(dayCount: Int, at time: Date = Date(), zone: TimeZone = .current) async throws -> HealthSnapshot {
        guard HKHealthStore.isHealthDataAvailable(), let window = StepWindow(at: time, dayCount: dayCount, zone: zone) else {
            throw ReadError.unavailable
        }
        try await store.requestAuthorization(toShare: [], read: [stepType])
        var interval = DateComponents()
        interval.calendar = window.calendar
        interval.timeZone = zone
        interval.day = 1
        let predicate = HKQuery.predicateForSamples(withStart: window.range.start, end: window.range.end)
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: stepType, predicate: predicate),
            options: .cumulativeSum, anchorDate: window.range.start, intervalComponents: interval)
        let collection = try await descriptor.result(for: store)
        let days = window.startDates.map { start in
            let sum = collection.statistics(for: start)?.sumQuantity()?.doubleValue(for: .count())
            return StepDay(date: window.dayLabel(start), steps: sum.map { Int($0.rounded()) })
        }
        return HealthSnapshot(at: time, zone: zone, days: days)
    }

    // Inspect only source product types, on the iPhone, for the period already reviewed.
    func watchEvidence(for snapshot: HealthSnapshot) async throws -> WatchEvidence {
        guard HKHealthStore.isHealthDataAvailable(),
              let time = ISO8601DateFormatter().date(from: snapshot.generatedAt),
              let zone = TimeZone(identifier: snapshot.timeZone),
              let window = StepWindow(at: time, dayCount: snapshot.days.count, zone: zone) else {
            throw ReadError.unavailable
        }
        let range = HKQuery.predicateForSamples(withStart: window.range.start, end: window.range.end,
                                                options: .strictStartDate)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: stepType, predicate: range,
                                      limit: WatchEvidence.limit,
                                      sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: false)]) { _, samples, error in
                if let error { continuation.resume(throwing: error); return }
                let types = (samples ?? []).map { $0.sourceRevision.productType }
                continuation.resume(returning: WatchEvidence(productTypes: types))
            }
            store.execute(query)
        }
    }

    enum ReadError: Error { case unavailable }
}


struct WatchEvidence {
    static let limit = 50
    let count: Int
    let found: Bool

    init(productTypes: [String?]) {
        let visible = productTypes.prefix(Self.limit)
        count = visible.count
        found = visible.contains { type in
            type?.lowercased().range(of: "^watch[0-9]+,[0-9]+$", options: .regularExpression) != nil
        }
    }

    var message: String {
        if count == 0 { return "No step samples were visible for this period." }
        let scope = count == 1 ? "the latest visible step sample" : "the latest \(count) visible step samples"
        if found { return "Apple Health identifies Apple Watch as a source in \(scope). The daily totals can include other sources." }
        return "Apple Watch was not identified as a source in \(scope)."
    }
}
