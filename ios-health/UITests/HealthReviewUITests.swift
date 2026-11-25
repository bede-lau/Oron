import XCTest

final class HealthReviewUITests: XCTestCase {
    func testReadOnlyPermissionThenReviewEmptySimulatorAndClearLocalExport() throws {
        let app = XCUIApplication()
        app.launch()
        app.buttons["Read steps for review"].tap()

        // The first request presents the native Health access sheet. On a repeated
        // run the simulator may already remember this app's step permission.
        let allow = app.buttons["Allow"]
        if allow.waitForExistence(timeout: 12) {
            let enable = app.buttons["Turn On All"]
            if enable.exists { enable.tap() }
            allow.tap()
        }
        let save = app.buttons["Save these totals on my iPhone"]
        XCTAssertTrue(save.waitForExistence(timeout: 20))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "No visible data")).firstMatch.exists)
        save.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Saved.")).firstMatch.waitForExistence(timeout: 4))
        app.buttons["Delete saved iPhone export"].tap()
        XCTAssertTrue(app.staticTexts["Local export cleared."].waitForExistence(timeout: 4))
        XCTAssertFalse(save.exists)
    }
}

