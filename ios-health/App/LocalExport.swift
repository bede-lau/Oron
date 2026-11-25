import Foundation

enum LocalExport {
    static let filename = "oron-health-steps.json"

    private static func directory() throws -> URL {
        let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true)
        var directory = documents.appendingPathComponent("Reviewed exports", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try directory.setResourceValues(resources)
        return directory
    }

    static func save(_ snapshot: HealthSnapshot) throws {
        let destination = try directory().appendingPathComponent(filename)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(snapshot).write(to: destination, options: [.atomic, .completeFileProtection])
    }

    static func remove() throws {
        let url = try directory().appendingPathComponent(filename)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }
}

