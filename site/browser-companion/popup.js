const status = document.querySelector("#status");
let inspectedTabId;
const send = message => new Promise(resolve => chrome.runtime.sendMessage(message, resolve));
const act = async (message, success) => {
  status.textContent = "Working…";
  const response = await send(message);
  if (response?.error) throw new Error(response.error);
  status.textContent = success(response);
  return response;
};
const grantSelect = document.querySelector("#grant");
const refreshGrants = async () => {
  const response = await send({ type: "grants", tabId: inspectedTabId });
  if (response?.error) throw new Error(response.error);
  grantSelect.replaceChildren(new Option(response.grants?.length ? "Choose an approved grant" : "No approved grants for this inspection", ""));
  for (const grant of response.grants || []) grantSelect.add(new Option(`${grant.operation}: ${grant.id}`, grant.id));
};
const initialize = async () => {
  const info = await send({ type: "status" });
  document.querySelector("#device").textContent = `Device: ${info.deviceId}`;
  document.querySelector("#origin").textContent = `Paired site: ${info.origin}`;
  document.querySelector("#pair").textContent = info.paired ? "Pair new code" : "Pair this browser";
};
document.querySelector("#pair").addEventListener("click", async () => {
  try { await act({ type: "pair", code: document.querySelector("#code").value.trim() }, () => "Paired. You can now inspect a form."); await initialize(); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#observe").addEventListener("click", async () => {
  try { await act({ type: "observe" }, result => `Observed ${result.title || result.url} (${result.fieldCount} field(s), ${result.formCount} form(s)). Nothing was filled or approved.`); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#availability").addEventListener("click", async () => {
  try {
    await act({ type: "availability" }, result => result.blocker ? `This page needs you (${result.blocker}). Nothing was read as available and nothing was booked.`
      : !result.date || !result.partySize ? "Couldn't find the selected day and party size on this page, so nothing counts as available. Nothing was changed or booked."
      : !result.slots.length ? (result.soldOut ? `The page says it has no tables for ${result.partySize} on ${result.date}. Nothing was changed or booked. Reply "check" to Oron.` : "Couldn't find any times on this page. That does not mean it is full. Nothing was changed or booked.")
      : `Read ${result.slots.length} time(s) for ${result.partySize} on ${result.date}${result.branch ? ` at ${result.branch}` : ""}: ${result.slots.join(", ") || "none"}. Nothing was changed or booked. Reply "check" to Oron.`);
  } catch (error) { status.textContent = error.message; }
});
document.querySelector("#shop-run").addEventListener("click", async () => {
  try {
    // Store access is asked for here, on your click, and only for the stores Oron shops on. Declining keeps everything else working.
    const origins = chrome.runtime.getManifest().optional_host_permissions || [];
    if (origins.length) { try { await chrome.permissions.request({ origins }); } catch { /* declined or unavailable */ } }
    await act({ type: "shop-run" }, result => !result.steps ? "No shopping steps are waiting. Start a search in Oron first."
      : `${result.summary} ${result.needsAccess ? "" : "Oron never signs in, pays or answers a verification page."}`.trim());
  } catch (error) { status.textContent = error.message; }
});
document.querySelector("#shop-read").addEventListener("click", async () => {
  try { await act({ type: "shop-read" }, result => `${result.summary} Nothing on the page was changed.`); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#inspect").addEventListener("click", async () => {
  try { const result = await act({ type: "inspect" }, result => result.recovering ? `Reinspection sent. A prior action remains paused; this new review cannot auto-submit it.` : `Inspection ${result.inspectionId} sent with ${result.fields} fields.${result.blockers?.length ? ` Oron will not fill this page (${result.blockers.map(kind => ({ login: "sign-in", captcha: "captcha", payment: "payment", otp: "one-time code", required_unsupported: "a required field it cannot fill" })[kind]).join(", ")}). Finish it yourself.` : ""}`); inspectedTabId = result.tabId; document.querySelector("#inspection").textContent = `Inspection: ${result.inspectionId}`; await refreshGrants(); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#refresh").addEventListener("click", async () => {
  try { await refreshGrants(); status.textContent = "Approved grants refreshed."; } catch (error) { status.textContent = error.message; }
});
document.querySelector("#apply").addEventListener("click", async () => {
  try { const result = await act({ type: "apply", tabId: inspectedTabId, grantId: grantSelect.value }, result => result.operation === "browser.form.submit_owned" ? `Filled ${result.fields} approved field(s). Form submission remains paused.` : `Filled ${result.fields} approved field(s) as a locked preview. This tab cannot submit or load anything. To send the form, open a fresh tab and enter the values yourself; copy-ready values are in your Oron review.`); document.querySelector("#submit").hidden = result.operation !== "browser.form.submit_owned"; document.querySelector("#handoff").hidden = result.operation !== "browser.form.fill"; } catch (error) { status.textContent = error.message; }
});
document.querySelector("#handoff").addEventListener("click", async () => {
  try { await act({ type: "handoff", tabId: inspectedTabId }, () => "Opened the form in a fresh tab. Nothing is filled there: enter the values and submit it yourself."); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#submit").addEventListener("click", async () => {
  try { await act({ type: "submit-owned", tabId: inspectedTabId }, () => "Owned fixture submission released. Outcome is recorded by the fixture."); } catch (error) { status.textContent = error.message; }
});
initialize();
