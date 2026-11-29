const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

(async function run() {
  let browser;
  let page;
  try {
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage({ acceptDownloads: true, locale: "de-DE" });
    const expectedAppVersion = process.env.EXPECTED_APP_VERSION;
    const expectedBuildSha = process.env.EXPECTED_BUILD_SHA;
    const expectedRunNumber = process.env.EXPECTED_RUN_NUMBER;
    assert.ok(expectedAppVersion, "Expected application version was not supplied by the workflow.");
    assert.match(expectedBuildSha || "", /^[a-f0-9]{7}$/, "Expected build SHA was not supplied by the workflow.");
    assert.match(expectedRunNumber || "", /^\d+$/, "Expected GitHub Actions run number was not supplied by the workflow.");
    const expectedBuildLabel = expectedBuildSha + " · Run " + expectedRunNumber;
    const expectedMetadataPath = "/Fit-Privacy-Cleaner/version-" + expectedAppVersion + "-" + expectedBuildSha + ".json";
    const assertFooterBuildInfo = async () => {
      await page.waitForFunction(({ version, build }) => {
        return window.fitCleanerVersionMetadataLoaded === true &&
          document.getElementById("appVersion")?.textContent === version &&
          document.getElementById("appBuild")?.textContent === build;
      }, { version: expectedAppVersion, build: expectedBuildLabel }, { timeout: 15000 });
      assert.equal(await page.locator("#appVersion").textContent(), expectedAppVersion, "Footer version must match the live version.json.");
      assert.equal(await page.locator("#appBuild").textContent(), expectedBuildLabel, "Footer build and run must match the live version.json.");
    };
    const versionMetadataRequests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === expectedMetadataPath) versionMetadataRequests.push(request.url());
    });
    page.on("pageerror", error => console.error("[browser page error]", error.message));
    page.on("console", message => { if (message.type() === "error") console.error("[browser console]", message.text()); });
    page.on("requestfailed", request => console.error("[request failed]", request.url(), request.failure()?.errorText || ""));
    page.on("response", response => { if (response.status() >= 400) console.error("[HTTP error]", response.status(), response.url()); });

    const response = await page.goto("http://127.0.0.1:4173/Fit-Privacy-Cleaner/", { waitUntil: "networkidle", timeout: 60000 });
    assert.ok(response && response.ok(), "Cleaner page did not load.");
    await page.waitForFunction(() => document.getElementById("runtimeStatus")?.classList.contains("success"), null, { timeout: 60000 });
    assert.match(await page.locator("#runtimeStatus").textContent(), /FIT Prozessor bereit/);
    await assertFooterBuildInfo();
    assert.equal(await page.locator("#privacySelection").isVisible(), false, "Removal options must stay hidden until analysis is complete.");
    assert.equal(await page.locator("#downloadButton").count(), 1);
    assert.equal(await page.locator("#sendFitButton").count(), 1);
    assert.equal(await page.locator("#downloadButton").isVisible(), false);
    assert.equal(await page.locator("#sendFitButton").isVisible(), false);
    assert.equal(await page.locator("#removeGps").isVisible(), false);
    assert.equal(await page.locator("#removeLocation").isVisible(), false);

    const fixture = process.env.FIT_TEST_FIXTURE;
    assert.ok(fixture && require("node:fs").existsSync(fixture), "Generated FIT fixture is missing.");
    await Promise.all([
      page.waitForURL(new RegExp("release-" + expectedAppVersion + "/index\\.en\\.html$")),
      page.locator('.language-switch a[href$="index.en.html"]').click()
    ]);
    await page.waitForFunction(() => document.documentElement.lang === "en" && document.getElementById("runtimeStatus")?.classList.contains("success"), null, { timeout: 60000 });
    assert.equal(await page.locator("#upload-title").textContent(), "Select FIT file");
    await assertFooterBuildInfo();

    await page.locator("#fileInput").setInputFiles(path.resolve(fixture));
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("File selected"), null, { timeout: 10000 });
    assert.equal(await page.locator("#results").evaluate(element => element.classList.contains("visible")), false, "Selecting a FIT file must not start analysis.");
    assert.equal(await page.locator("#privacySelection").isVisible(), false, "Removal options must not be shown before analysis.");
    assert.equal(await page.locator("#removeGps").isVisible(), false);
    assert.equal(await page.locator("#analyzeButton").isEnabled(), true);

    await page.locator("#analyzeButton").click();
    await page.waitForFunction(() => document.getElementById("results")?.classList.contains("visible"), null, { timeout: 75000 });
    assert.match(await page.locator("#analysisExplanation").textContent(), /The original FIT file was only read/);
    const analysisSummary = await page.locator("#checks").textContent();
    assert.match(analysisSummary, /Included in this file/);
    assert.doesNotMatch(analysisSummary, /Not included/, "An empty missing-data section must not be shown.");
    assert.match(analysisSummary, /GPS track points/);
    assert.match(analysisSummary, /Start and finish locations/);
    assert.match(analysisSummary, /Heart rate/);
    assert.doesNotMatch(analysisSummary, /Found in your file|Not found in your file/);
    for (const label of ["GPS track points","Start and finish locations","Heart rate","Power","Cadence","Speed","Device information","User profile","Developer fields"]) {
      assert.ok(analysisSummary.split(label).length - 1 <= 1, label + " must appear no more than once in the summary.");
    }
    assert.doesNotMatch(await page.locator("#analysisExplanation").textContent(), /Found in your file/);
    assert.equal(await page.locator(".analysis-kept").count(), 0, "The repeated training data preservation paragraph should be gone.");
    assert.equal(await page.locator("#privacySelection").isVisible(), true);
    for (const id of ["optionGps","optionLocation","optionHeartRate","optionPower","optionCadence"]) {
      assert.equal(await page.locator("#" + id).isVisible(), true, id + " was present in the fixture but has no removal option.");
    }
    assert.equal(await page.locator("#optionDeveloper").count(), 0, "Custom app fields must not be offered as a removable category.");
    assert.equal(await page.locator("#removeDeveloper").count(), 0, "There must be no control to remove custom app fields.");
    assert.deepEqual(await page.locator(".options article").evaluateAll(items => items.map(item => item.id)),
      ["optionDevice","optionHeartRate","optionPower","optionCadence","optionLocation","optionGps"],
      "Privacy options must follow the agreed priority order.");
    assert.match(await page.locator("#optionLocation").textContent(), /optional/i);
    assert.match(await page.locator("#optionGps").textContent(), /not recommended/i);
    assert.match(await page.locator("#optionGps").textContent(), /Affects maps and route analysis/i);
    await page.locator("#removeGps").check();
    assert.match(await page.locator("#privacyPreviewList").textContent(), /GPS track points/);
    assert.doesNotMatch(await page.locator("#privacyPreviewList").textContent(), /Start and finish locations/);
    await page.locator("#removeGps").uncheck();
    await page.locator("#removeLocation").check();
    assert.match(await page.locator("#privacyPreviewList").textContent(), /Start and finish locations/);
    assert.doesNotMatch(await page.locator("#privacyPreviewList").textContent(), /GPS track points/);
    await page.locator("#removeLocation").uncheck();
    for (const id of ["removeGps","removeLocation","removeHeartRate","removePower","removeCadence"]) await page.locator("#" + id).check();
    assert.match(await page.locator("#privacyPreviewList").textContent(), /GPS track points/);
    assert.match(await page.locator("#privacyPreviewList").textContent(), /Start and finish locations/);
    assert.match(await page.locator("#privacyPreviewList").textContent(), /Heart rate/);
    assert.match(await page.locator("#privacyPreviewList").textContent(), /Power/);
    assert.match(await page.locator("#privacyPreviewList").textContent(), /Cadence/);
    assert.equal(await page.locator("#results").evaluate(element => element.classList.contains("visible")), true, "Changing removal options must not invalidate the analysis.");
    assert.equal(await page.locator("#cleanButton").isEnabled(), true);

    await page.locator("#cleanButton").click();
    await page.waitForFunction(() => document.getElementById("cleanedPanel") && !document.getElementById("cleanedPanel").hidden, null, { timeout: 75000 });
    assert.match(await page.locator("#cleanSummaryText").textContent(), /Nothing has been uploaded/);
    assert.match(await page.locator("#cleanedDetails").textContent(), /GPS track point coordinates removed/);
    assert.match(await page.locator("#cleanedDetails").textContent(), /Start and finish location coordinates removed/);
    assert.equal(await page.locator("#downloadButton").isEnabled(), true);
    assert.equal(await page.locator("#downloadButton").count(), 1, "There must be only one download button.");
    assert.equal(await page.locator("#sendFitButton").count(), 1, "There must be only one send button.");
    assert.equal(await page.locator("#jumpToSendButton").count(), 0, "The duplicate send navigation button must be removed.");
    assert.equal(await page.locator("#downloadAfterSendButton").count(), 0, "The duplicate post submission download button must be removed.");
    assert.equal(await page.locator("#downloadButton").evaluate(el => el.closest("form")?.id), "donateForm", "The download button must be at the end of the contribution form.");
    assert.equal(await page.locator("#donateContact").evaluate(el => Boolean(el.compareDocumentPosition(document.getElementById("downloadButton")) & Node.DOCUMENT_POSITION_FOLLOWING)), true, "The download button must appear after the optional form fields.");
    assert.equal(await page.locator("#donateSport").isVisible(), true);
    assert.equal(await page.locator("#sendFitButton").isDisabled(), true);
    assert.equal(await page.locator("#donateConsent").count(), 0, "The separate consent checkbox should be removed.");
    assert.equal(await page.locator("#donateName").getAttribute("required"), null);
    assert.equal(await page.locator("#donateContact").getAttribute("required"), null);
    assert.match(await page.locator("#donateForm").textContent(), /Name and email are optional/);

    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.locator("#downloadButton").click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /_anonymized\.fit$/);

    await page.route("https://garmin-abruf.andigreen.workers.dev/api/fit-submissions", async route => {
      const body = route.request().postData() || "";
      assert.doesNotMatch(body, /Test User/);
      assert.match(body, /Windsurfen/);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "smoke-test" }) });
    });
    await page.locator("#donateSport").selectOption("Windsurfen");
    await page.locator("#sendFitButton").click();
    await page.waitForFunction(() => document.getElementById("sendStatus")?.classList.contains("success"), null, { timeout: 15000 });
    assert.match(await page.locator("#completionMessage").textContent(), /sent to SurfsApp development/);
    assert.equal(await page.locator("#completionPanel").isVisible(), true);
    assert.equal(await page.locator("#results").evaluate(element => element.classList.contains("visible")), false);
    assert.equal(await page.locator("#downloadAfterSendButton").count(), 0, "No second download button should appear after submission.");
    assert.equal(await page.locator("#backHomeLink").getAttribute("href"), "/Fit-Privacy-Cleaner/");
    assert.equal(await page.locator("#manualHomeLink").getAttribute("href"), "https://andisgreened.github.io/surfsapp/");
    assert.equal(await page.locator("#manualHomeLink").isVisible(), true, "The guide home link must be visible after successful submission.");
    await Promise.all([
      page.waitForURL(new RegExp("release-" + expectedAppVersion + "/index\\.en\\.html$")),
      page.locator("#backHomeLink").click()
    ]);

    const cleanerScriptPromise = page.waitForResponse(response => response.url().includes("/Fit-Privacy-Cleaner/cleaner-flow.js?v="), { timeout: 15000 });
    const blazorScriptPromise = page.waitForResponse(response => response.url().includes("/Fit-Privacy-Cleaner/_framework/blazor.webassembly.js"), { timeout: 15000 });
    const versioned = await page.goto("http://127.0.0.1:4173/Fit-Privacy-Cleaner/release-" + expectedAppVersion + "/?lang=de", { waitUntil: "networkidle", timeout: 60000 });
    assert.ok(versioned && versioned.ok(), "Version " + expectedAppVersion + " page did not load.");
    const [cleanerScriptResponse, blazorScriptResponse] = await Promise.all([cleanerScriptPromise, blazorScriptPromise]);
    assert.equal(cleanerScriptResponse.status(), 200, "Versioned page must load the shared cleaner script from the site root.");
    assert.equal(blazorScriptResponse.status(), 200, "Versioned page must load Blazor from the site root.");
    await page.waitForFunction(() => document.getElementById("runtimeStatus")?.classList.contains("success"), null, { timeout: 60000 });
    await assertFooterBuildInfo();
    assert.equal(await page.locator("#privacySelection").isVisible(), false);
    assert.equal(await page.locator("#removeGps").isVisible(), false);
    assert.equal(await page.locator("#removeLocation").isVisible(), false);
    assert.equal(await page.locator("#analyzeButton").isDisabled(), true);
    assert.ok(versionMetadataRequests.length >= 3, "German, English, and direct release page loads must fetch the release specific version metadata file.");
    assert.ok(versionMetadataRequests.every(url => new URL(url).pathname === expectedMetadataPath && new URL(url).searchParams.has("_")), "Version metadata requests must use the unique release path and cache busting query.");
    console.log("FIT Privacy Cleaner " + expectedAppVersion + " browser end-to-end tests passed.");
  } catch (error) {
    if (page) {
      await page.screenshot({ path: "artifacts/browser-smoke-failure.png", fullPage: true }).catch(() => {});
      console.error("Runtime status at failure:", await page.locator("#runtimeStatus").textContent().catch(() => "unavailable"));
    }
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
  }
})();