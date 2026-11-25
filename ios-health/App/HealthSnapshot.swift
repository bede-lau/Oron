import Foundation

struct StepDay: Codable, Equatable, Identifiable {
    let date: String
    let steps: Int?
    var id: String { date }

    enum CodingKeys: String, CodingKey { case date, steps }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(date, forKey: .date)
        try values.encode(steps, forKey: .steps)
    }
}

struct HealthSnapshot: Codable, Equatable {
    let format: String
    let generatedAt: String
    let timeZone: String
    let days: [StepDay]

    init(at time: Date, zone: TimeZone, days: [StepDay]) {
        self.format = "oron.apple-health.steps.v1"
        self.generatedAt = ISO8601DateFormatter().string(from: time)
        self.timeZone = zone.identifier
        self.days = days
    }
}

struct StepWindow {
    let calendar: Calendar
    let range: DateInterval
    let startDates: [Date]

    init?(at time: Date, dayCount: Int, zone: TimeZone) {
        guard [1, 7].contains(dayCount) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let today = calendar.startOfDay(for: time)
        let dates = (1...dayCount).reversed().compactMap { calendar.date(byAdding: .day, value: -$0, to: today) }
        guard let start = dates.first, dates.count == dayCount else { return nil }
        self.calendar = calendar
        self.range = DateInterval(start: start, end: today)
        self.startDates = dates
    }

    func dayLabel(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }
}

