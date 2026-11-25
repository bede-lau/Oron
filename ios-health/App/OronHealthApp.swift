import SwiftUI

@main
struct OronHealthApp: App {
    var body: some Scene { WindowGroup { HealthReview() } }
}

private struct HealthReview: View {
    @Environment(\.scenePhase) private var phase
    @State private var dayCount = 1
    @State private var snapshot: HealthSnapshot?
    @State private var reading = false
    @State private var requestID = UUID()
    @State private var notice = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Period", selection: $dayCount) {
                        Text("Yesterday").tag(1)
                        Text("Last 7 complete days").tag(7)
                    }
                    .disabled(reading)
                    .onChange(of: dayCount) { _, _ in snapshot = nil; notice = "" }
                    Button(reading ? "Reading steps…" : "Read steps for review") {
                        Task { await read() }
                    }.disabled(reading)
                } header: { Text("Daily step totals") }
                footer: { Text("Apple Health combines available sources, including iPhone and paired Apple Watch. You choose step access in the permission sheet.") }

                if let snapshot {
                    Section {
                        ForEach(snapshot.days) { day in
                            LabeledContent(day.date) {
                                if let count = day.steps { Text(count.formatted()) }
                                else { Text("No visible data") }
                            }
                        }
                        Text(snapshot.timeZone).foregroundStyle(.secondary)
                        Button("Save these totals on my iPhone") {
                            do {
                                try LocalExport.save(snapshot)
                                notice = "Saved. In Oron Settings, choose Apple Health, then select On My iPhone → Oron Health → Reviewed exports."
                            } catch { notice = "Couldn’t save the local file. Try again." }
                        }
                        Button("Discard preview") { self.snapshot = nil; notice = "" }
                    } header: { Text("Review before saving") }
                    footer: { Text("Saving replaces the previous export on this iPhone. Oron receives it after you select and confirm it in Oron Settings.") }
                }

                Section {
                    Button("Delete saved iPhone export", role: .destructive) {
                        do { try LocalExport.remove(); snapshot = nil; notice = "Local export cleared." }
                        catch { notice = "Couldn’t remove the local file." }
                    }
                } footer: { Text("Manage step access in Health → your profile → Apps. Remove an imported copy in Oron Settings.") }

                if !notice.isEmpty { Text(notice).accessibilityLabel(notice) }
            }
            .navigationTitle("Oron Health")
        }
        .privacySensitive()
        .onChange(of: phase) { _, newPhase in
            if newPhase == .background {
                requestID = UUID()
                reading = false
                snapshot = nil
                notice = ""
            }
        }
    }

    @MainActor private func read() async {
        guard !reading else { return }
        let id = UUID()
        requestID = id
        reading = true
        snapshot = nil
        notice = ""
        defer { if requestID == id { reading = false } }
        do {
            let result = try await StepReader().read(dayCount: dayCount)
            if requestID == id { snapshot = result }
        } catch {
            if requestID == id { notice = "Couldn’t read steps. Check Apple Health on this iPhone and try again." }
        }
    }
}

