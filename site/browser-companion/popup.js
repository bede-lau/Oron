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
document.querySelector("#inspect").addEventListener("click", async () => {
  try { const result = await act({ type: "inspect" }, result => result.recovering ? `Reinspection sent. A prior action remains paused; this new review cannot auto-submit it.` : `Inspection ${result.inspectionId} sent with ${result.fields} fields.`); inspectedTabId = result.tabId; document.querySelector("#inspection").textContent = `Inspection: ${result.inspectionId}`; await refreshGrants(); } catch (error) { status.textContent = error.message; }
});
document.querySelector("#refresh").addEventListener("click", async () => {
  try { await refreshGrants(); status.textContent = "Approved grants refreshed."; } catch (error) { status.textContent = error.message; }
});
document.querySelector("#apply").addEventListener("click", async () => {
  try { const result = await act({ type: "apply", tabId: inspectedTabId, grantId: grantSelect.value }, result => `Filled ${result.fields} approved field(s). Form submission remains paused.`); document.querySelector("#submit").hidden = result.operation !== "browser.form.submit_owned"; } catch (error) { status.textContent = error.message; }
});
document.querySelector("#submit").addEventListener("click", async () => {
  try { await act({ type: "submit-owned", tabId: inspectedTabId }, () => "Owned fixture submission released. Outcome is recorded by the fixture."); } catch (error) { status.textContent = error.message; }
});
initialize();
