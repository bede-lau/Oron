import XCTest

final class HealthReviewUITests: XCTestCase {
    func testReadOnlyPermissionThenReviewEmptySimulatorAndClearLocalExport() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.buttons["Read steps for review"].tap()

        // The first request presents the native Health access sheet. On a repeated
        // run the simulator may already remember this app's step permission.
        let allow = app.buttons["UIA.Health.AuthSheet.DoneButton"]
        if allow.waitForExistence(timeout: 12) {
            // Steps is the only requested data type. On a fresh simulator, Allow
            // is disabled until the user turns on that individual permission.
            let steps = app.switches.firstMatch
            XCTAssertTrue(steps.waitForExistence(timeout: 5), app.debugDescription)
            if steps.value as? String != "1" { steps.tap() }
            let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: allow)
            XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed, app.debugDescription)
            allow.tap()
        }
        let save = app.buttons["Save these totals on my iPhone"]
        XCTAssertTrue(save.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "No visible data", "No visible data")).firstMatch.exists)
        app.buttons["Check for Apple Watch samples"].tap()
        XCTAssertTrue(app.staticTexts["No step samples were visible for this period."].waitForExistence(timeout: 8))
        save.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Saved.")).firstMatch.waitForExistence(timeout: 4))
        app.buttons["Delete saved iPhone export"].tap()
        XCTAssertTrue(app.staticTexts["Local export cleared."].waitForExistence(timeout: 4))
        XCTAssertFalse(save.exists)
    }
}
