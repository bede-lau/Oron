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

    enum ReadError: Error { case unavailable }
}

