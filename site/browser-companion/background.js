import { fieldHash, normalizeSnapshot, schemaHash } from "./protocol.mjs";
import { SHOP_LIMITS, captureShopPage, merchantForHost } from "./shopping.mjs";

const DEFAULT_ORIGIN = "https://oron-assistant-260929.bedelau59.chatgpt.site";
const inspectionByTab = new Map();
let relayTabId;
const expiresAt = value => typeof value === "number" ? value : Date.parse(value);
const inspectionKey = tabId => `oron-inspection-${tabId}`;
const pausedKey = tabId => `oron-paused-${tabId}`;
const networkRuleId = tabId => tabId + 1;
const guardedResourceTypes = ["main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "csp_report", "media", "websocket", "webtransport", "webbundle", "other"];

const originFor = async () => {
  const { siteOrigin } = await chrome.storage.local.get("siteOrigin");
  if (siteOrigin) return new URL(siteOrigin).origin;
  const host = chrome.runtime.getManifest().host_permissions?.[0];
  return host ? new URL(host.replace(/\/$/, "").replace(/\/\*$/, "")).origin : DEFAULT_ORIGIN;
};
const deviceId = async () => {
  const value = (await chrome.storage.local.get("deviceId")).deviceId;
  if (value) return value;
  const generated = crypto.randomUUID();
  await chrome.storage.local.set({ deviceId: generated });
  return generated;
};
const auth = async () => {
  const values = await chrome.storage.local.get(["deviceId", "deviceToken"]);
  if (!values.deviceId || !values.deviceToken) throw Error("Pair this browser companion first.");
  return { Authorization: `Bearer ${values.deviceToken}`, "X-Oron-Device": values.deviceId };
};
const waitForTab = tabId => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); reject(Error("Timed out opening the Oron relay tab.")); }, 15_000);
  const listener = (id, info) => { if (id === tabId && info.status === "complete") { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); } };
  chrome.tabs.onUpdated.addListener(listener);
});
const relayTab = async origin => {
  if (relayTabId) {
    try {
      const tab = await chrome.tabs.get(relayTabId);
      if (tab.url && new URL(tab.url).origin === origin && new URL(tab.url).pathname === "/browser") return tab;
    } catch { relayTabId = undefined; }
  }
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const existing = tabs.find(tab => tab.url && new URL(tab.url).pathname === "/browser");
  if (existing?.id) { relayTabId = existing.id; return existing; }
  const tab = await chrome.tabs.create({ url: `${origin}/browser`, active: false });
  if (!tab.id) throw Error("Unable to open the Oron relay tab.");
  await waitForTab(tab.id);
  relayTabId = tab.id;
  return tab;
};

// This runs in the paired site's main world so its existing same-origin SSO session
// accompanies each request. The extension itself has no broad cross-origin access.
const siteFetch = async (path, { method = "GET", body, headers = {} } = {}) => {
  const origin = await originFor();
  const tab = await relayTab(origin);
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: "MAIN",
    func: async ({ url, requestMethod, requestBody, requestHeaders }) => {
      const response = await fetch(url, { method: requestMethod, credentials: "include", headers: requestHeaders, body: requestBody ? JSON.stringify(requestBody) : undefined });
      const text = await response.text(); let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = { detail: text }; }
      return { ok: response.ok, status: response.status, json };
    },
    args: [{ url: new URL(path, origin).href, requestMethod: method, requestBody: body, requestHeaders: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }],
  });
  if (!result?.ok) throw Error(result?.json?.error || result?.json?.detail || `Oron request failed (${result?.status ?? "network"}).`);
  return result.json;
};
const deviceFetch = async (path, options = {}) => siteFetch(path, { ...options, headers: { ...(await auth()), ...options.headers } });
const persistInspection = async (tabId, record) => chrome.storage.session.set({ [inspectionKey(tabId)]: { snapshot: record.snapshot, schemaHash: record.schemaHash, inspectionId: record.inspectionId } });
const recordFor = async tabId => {
  const inMemory = inspectionByTab.get(tabId);
  if (inMemory) return inMemory;
  const stored = (await chrome.storage.session.get(inspectionKey(tabId)))[inspectionKey(tabId)];
  if (!stored) return undefined;
  const snapshot = normalizeSnapshot(stored.snapshot);
  if (snapshot.tabId !== tabId || typeof stored.schemaHash !== "string" || typeof stored.inspectionId !== "string") return undefined;
  const record = { snapshot, schemaHash: stored.schemaHash, inspectionId: stored.inspectionId };
  inspectionByTab.set(tabId, record);
  return record;
};
const pausedState = async tabId => (await chrome.storage.session.get(pausedKey(tabId)))[pausedKey(tabId)];

// One self-contained page function for both reading and filling, so the fill re-reads the form with exactly the
// rules the inspection used. It returns { error } instead of throwing: Chrome reports a thrown page error as an
// empty result, which used to surface as an unrelated message.
const pageForm = request => {
 try {
  const supportedInputTypes = new Set(["text", "email", "tel", "url", "date"]);
  const sensitive = /(?:pass(?:word|code)?|credential|otp|one[ _-]?time|auth(?:entication|orization)?|cvc|cvv|card|cc-|payment|security.?code)/i;
  const consent = /\b(?:terms|conditions|privacy\s+policy|consent|agree|accept|waiver|code\s+of\s+conduct|gdpr|marketing|newsletter|subscribe)\b/i;
  const clean = value => (value || "").replace(/\s+/g, " ").trim();
  const visible = element => { const style = getComputedStyle(element), rect = element.getBoundingClientRect(); return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0; };
  const control = element => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
  // A text input that drives a script-built menu (React selects, autocompletes). Typing into it does not choose a value.
  const widget = element => element instanceof HTMLInputElement && (element.getAttribute("role") === "combobox" || ["listbox", "menu", "tree", "grid", "dialog", "true"].includes(element.getAttribute("aria-haspopup") || "") || ["list", "both"].includes(element.getAttribute("aria-autocomplete") || ""));
  const eligible = element => {
    if (!control(element) || !visible(element) || element.disabled || element.readOnly || widget(element)) return false;
    const description = `${element.name} ${element.id} ${element.autocomplete} ${element.getAttribute("aria-label") || ""}`;
    if (sensitive.test(description) || element.autocomplete === "one-time-code") return false;
    return !(element instanceof HTMLInputElement) || supportedInputTypes.has(element.type) || element.type === "checkbox";
  };
  const needed = element => element.required === true || element.getAttribute("aria-required") === "true";
  // The control's own label, then the single label of the nearest wrapper that holds this control and no other.
  const nearLabel = element => {
    for (let node = element.parentElement, depth = 0; node && depth < 5 && !(node instanceof HTMLFormElement); node = node.parentElement, depth++) {
      if (node.querySelectorAll("input:not([type=hidden]), textarea, select").length !== 1) return "";
      const labels = node.querySelectorAll("label");
      if (labels.length === 1) return clean(labels[0].innerText);
      if (labels.length > 1) return "";
    }
    return "";
  };
  const labelled = element => clean([...(element.getAttribute("aria-labelledby") || "").split(/\s+/)].map(id => id && document.getElementById(id)?.innerText).filter(Boolean).join(" "));
  const labelOf = element => (clean(element.labels?.[0]?.innerText) || element.getAttribute("aria-label") || labelled(element) || nearLabel(element) || element.getAttribute("placeholder") || element.name || element.id || "Field").slice(0, 160);
  // Luma only: its own page data lists each registration question. A menu question is reported with those options
  // as a choice the owner makes on the page; Oron never types into or clicks the menu.
  const lumaChoices = () => {
    if (!["luma.com", "lu.ma"].includes(location.hostname)) return [];
    try {
      const questions = JSON.parse(document.querySelector("script#__NEXT_DATA__")?.textContent || "{}")?.props?.pageProps?.initialData?.data?.registration_questions;
      return (Array.isArray(questions) ? questions : []).filter(question => question && ["select", "dropdown"].includes(question.question_type) && typeof question.label === "string" && Array.isArray(question.options) && question.options.length > 0 && question.options.length <= 200 && question.options.every(option => typeof option === "string" && option && option.length <= 300));
    } catch { return []; }
  };
  const choices = lumaChoices();
  const question = element => clean(labelOf(element).replace(/\*\s*$/, ""));
  const manualChoice = element => {
    if (!widget(element) || !visible(element) || element.disabled) return null;
    const matches = choices.filter(item => clean(item.label) === question(element));
    return matches.length === 1 ? matches[0] : null;
  };
  const fieldOk = element => eligible(element) || !!manualChoice(element);

  // Scope: an open dialog wins over the page behind it. More than one candidate is refused, never guessed.
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')].filter(node => visible(node));
  const outer = dialogs.filter(node => !dialogs.some(other => other !== node && other.contains(node)));
  const withFields = outer.filter(node => [...node.querySelectorAll("input, textarea, select")].some(fieldOk));
  if (withFields.length > 1) throw Error("More than one open dialog has fields. Close the others, then inspect again.");
  const scope = withFields[0] || (outer.length ? null : document);
  if (!scope) throw Error("The open dialog has no fields Oron can read. Close it or open the form, then inspect again.");
  const all = [...scope.querySelectorAll("input, textarea, select")].filter(fieldOk);
  if (!all.length) throw Error("No supported visible form was found in this tab.");
  const forms = [...new Set(all.map(element => element.closest("form")).filter(Boolean))];
  if (!forms.length) throw Error(scope === document ? "No supported visible form was found in this tab." : "The open dialog has fields but no form element, so Oron can’t bind to it. Fill it yourself.");
  if (scope !== document && forms.length > 1) throw Error("The open dialog shows more than one form. Oron needs exactly one.");
  const marked = request.formId ? forms.find(candidate => candidate.dataset.oronFormId === request.formId) : null;
  if (request.formId && !marked) throw Error("The inspected form is no longer present.");
  const form = marked || forms[0];
  const nonce = crypto.randomUUID().slice(0, 12);
  if (!form.dataset.oronFormId) form.dataset.oronFormId = `oron-form-${nonce}`;
  const fields = [...form.querySelectorAll("input, textarea, select")].filter(fieldOk).map((element, index) => {
    if (!element.dataset.oronFieldId) element.dataset.oronFieldId = `oron-field-${nonce}-${index}`;
    const choice = manualChoice(element);
    const type = choice ? "select" : element instanceof HTMLTextAreaElement ? "textarea" : element instanceof HTMLSelectElement ? "select" : element.type;
    const options = choice ? choice.options.map(option => ({ value: option, label: option })) : element instanceof HTMLSelectElement ? [...element.options].map(option => ({ value: option.value, label: option.text })) : null;
    return { id: element.dataset.oronFieldId, name: element.name || "", label: labelOf(element), type, autocomplete: element.autocomplete || "", disabled: false, readOnly: false, visible: true, ...(needed(element) ? { required: true } : {}), ...(choice ? { manual: true } : {}), ...(options ? { options } : {}) };
  });
  if (!fields.length) throw Error("The form has no supported fields to inspect.");
  if (fields.length > 30) throw Error(`This form has ${fields.length} fields. Oron reads at most 30.`);
  // States Oron never works through. Each one is reported, and the server then keeps the review pending and unapprovable.
  const blockers = [], block = (kind, label = "") => { if (blockers.length < 12 && !blockers.some(item => item.kind === kind && item.label === label)) blockers.push({ kind, label }); };
  const shown = [...scope.querySelectorAll("input, textarea, select")].filter(element => !(element instanceof HTMLInputElement && element.type === "hidden") && visible(element));
  const words = element => `${element.name} ${element.id} ${element.autocomplete} ${element.getAttribute("aria-label") || ""} ${element.getAttribute("placeholder") || ""} ${element.labels?.[0]?.innerText || ""}`;
  if (shown.some(element => element.type === "password")) block("login");
  if (document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="challenges.cloudflare.com"], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]')) block("captcha");
  if (shown.some(element => /^cc-/.test(element.autocomplete || "") || /credit.?card|card.?(?:number|holder|expiry)|\bcvc\b|\bcvv\b|security.?code|\biban\b|sort.?code/i.test(words(element))) || document.querySelector('iframe[src*="js.stripe.com"], iframe[name^="__privateStripeFrame"], iframe[src*="checkout.com"], iframe[src*="adyen"], iframe[src*="braintree"], iframe[src*="paypal.com"]')) block("payment");
  if (shown.some(element => element.autocomplete === "one-time-code" || /\botp\b|one[ _-]?time|verification.?code|passcode|\b2fa\b/i.test(words(element)))) block("otp");
  for (const element of shown) if (element.closest("form") === form && needed(element) && !element.disabled && !fieldOk(element) && element.type !== "password") block("required_unsupported", labelOf(element) === "Field" ? "A required field" : labelOf(element));
  for (const element of form.querySelectorAll('[aria-required="true"]:not(input):not(textarea):not(select)')) if (visible(element)) block("required_unsupported", (element.getAttribute("aria-label") || element.id || "A required field").replace(/\s+/g, " ").slice(0, 160));
  const snapshot = { ...(blockers.length ? { blockers } : {}), url: location.href, navigationId: `${location.href}#${performance.timeOrigin}`, form: { id: form.dataset.oronFormId, action: form.action, method: (form.method || "get").toLowerCase() }, fields };
  if (request.mode !== "fill") return snapshot;

  const { grant, expectedSnapshot } = request;
  if (location.href !== grant.binding.url || snapshot.navigationId !== grant.binding.navigationId || form.action !== expectedSnapshot.form.action || snapshot.form.method !== expectedSnapshot.form.method) throw Error("The tab navigated or form changed after approval.");
  if (blockers.length) throw Error("The page now shows something Oron never works through. Inspect it again.");
  const same = (left, right) => ["id", "name", "label", "type", "autocomplete", "disabled", "readOnly", "visible"].every(key => left[key] === right[key]) && (left.required === true) === (right.required === true) && (left.manual === true) === (right.manual === true) && (left.options || []).length === (right.options || []).length && (left.options || []).every((option, index) => option.value === right.options[index].value && option.label === right.options[index].label);
  if (fields.length !== expectedSnapshot.fields.length || fields.some((field, index) => !same(field, expectedSnapshot.fields[index]))) throw Error("The live form schema changed after inspection.");
  for (const expected of expectedSnapshot.fields) {
    const matches = [...document.querySelectorAll(`[data-oron-field-id="${CSS.escape(expected.id)}"]`)];
    if (matches.length !== 1 || matches[0].closest("form") !== form || !fieldOk(matches[0])) throw Error("An approved field moved or became unsafe after inspection.");
  }
  const changed = [];
  for (const field of grant.fields) {
    const element = document.querySelector(`[data-oron-field-id="${CSS.escape(field.id)}"]`);
    if (!control(element) || element.closest("form") !== form) throw Error(`Approved field ${field.id} is no longer writable.`);
    if (manualChoice(element) || widget(element)) throw Error("Oron never sets a menu choice. Choose it on the page yourself.");
    if (!eligible(element)) throw Error(`Approved field ${field.id} is no longer writable.`);
    // Terms, consent, waiver and marketing boxes are never set here, whatever the grant holds.
    if (element instanceof HTMLInputElement && element.type === "checkbox" && consent.test(`${element.name} ${labelOf(element)}`)) throw Error("Oron never ticks terms, consent or marketing boxes. Tick it on the page yourself.");
    if (element instanceof HTMLInputElement && element.type === "checkbox") Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set.call(element, field.value === "true");
    else {
      // The prototype setter (not the element's own property) is what React-controlled inputs observe.
      const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, field.value);
    }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: field.value }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    changed.push({ id: field.id, element });
  }
  // Read back after every event has run, so a page that rewrites or rejects a value is caught.
  return { changed: changed.map(({ id, element }) => ({ id, value: element instanceof HTMLInputElement && element.type === "checkbox" ? String(element.checked) : element.value })) };
 } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
};
const installSubmitGuard = () => {
  if (window.__oronSubmitGuard) return true;
  const originalSubmit = HTMLFormElement.prototype.submit, originalRequestSubmit = HTMLFormElement.prototype.requestSubmit;
  const guard = { allow: false, originalSubmit, originalRequestSubmit };
  document.addEventListener("submit", event => { if (!guard.allow) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  HTMLFormElement.prototype.submit = function () { if (guard.allow) return guard.originalSubmit.call(this); };
  HTMLFormElement.prototype.requestSubmit = function (submitter) { if (guard.allow) return guard.originalRequestSubmit.call(this, submitter); };
  window.__oronSubmitGuard = guard;
  return true;
};
const execute = async (tabId, func, args = [], world) => {
  const output = await chrome.scripting.executeScript({ target: { tabId }, func, args, ...(world ? { world } : {}) });
  if (!output[0] || !("result" in output[0])) throw Error("The page script did not return a result.");
  return output[0].result;
};
// Chrome hands back null when a page script throws or the page blocks it. Say that, rather than a later unrelated error.
const readForm = async (tabId, request) => {
  const result = await execute(tabId, pageForm, [request]);
  if (!result || typeof result !== "object") throw Error("This page could not be read. Reload it, open the form, then inspect again.");
  if (typeof result.error === "string") throw Error(result.error);
  return result;
};
const verifyLiveRecord = async (tabId, record) => {
  const raw = await readForm(tabId, { mode: "read", formId: record.snapshot.form.id });
  const snapshot = normalizeSnapshot({ ...raw, tabId });
  if (await schemaHash(snapshot) !== record.schemaHash || snapshot.navigationId !== record.snapshot.navigationId || snapshot.form.id !== record.snapshot.form.id) throw Error("The live form schema changed after inspection. Inspect and review it again.");
  return snapshot;
};
const installNetworkGuard = async (tabId, grantId) => {
  const id = networkRuleId(tabId);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{ id, priority: 1, action: { type: "block" }, condition: { tabIds: [tabId], resourceTypes: guardedResourceTypes } }],
  });
  await chrome.storage.session.set({ [pausedKey(tabId)]: { grantId, tabId } });
};
const removeNetworkGuard = async tabId => {
  try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [networkRuleId(tabId)] }); }
  finally { await chrome.storage.session.remove(pausedKey(tabId)); }
};
const receipt = async (grantId, status, hash, detail) => { try { await deviceFetch("/api/browser/device/receipt", { method: "POST", body: { grantId, status, fieldHash: hash, ...(detail ? { detail } : {}) } }); } catch (error) { console.warn("Oron receipt delivery failed", error); } };
const bindingFor = record => ({ url: record.snapshot.url, tabId: record.snapshot.tabId, navigationId: record.snapshot.navigationId, schemaHash: record.schemaHash });

// Read-only page observation: what the page is, never what it may fill. Nothing is stored locally and no grant can derive from it.
const captureObservation = () => {
  const headings = [...document.querySelectorAll("h1, h2, h3")].map(node => (node.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 12);
  const fields = [...document.querySelectorAll("input, select, textarea")].filter(node => !(node instanceof HTMLInputElement && node.type === "hidden")).length;
  return { url: location.href, title: document.title || "", headings, fieldCount: fields, formCount: document.forms.length };
};
const observe = async tabId => {
  const page = await execute(tabId, captureObservation);
  const response = await deviceFetch("/api/browser/device/observe", { method: "POST", body: { page } });
  return { observationId: response.id, url: response.url, title: response.title, headings: response.headings?.length || 0, fieldCount: response.fieldCount, formCount: response.formCount, tabId };
};
// Read-only table times: reads what a venue's booking page is already showing (selected branch, day, party size and the
// listed times). It dispatches no events, clicks nothing, fills nothing and changes nothing on the page.
const captureAvailability = () => {
  const clean = value => (value || "").replace(/\s+/g, " ").trim();
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  const describe = node => `${node.getAttribute("name") || ""} ${node.id || ""} ${node.getAttribute("aria-label") || ""} ${clean(node.labels?.[0]?.textContent)}`;
  const controls = [...document.querySelectorAll("input, select")].filter(node => node.type !== "hidden" && visible(node));
  const named = pattern => controls.find(node => pattern.test(describe(node)));
  const dateControl = controls.find(node => node.type === "date") || named(/\b(date|day)\b/i);
  const partyControl = named(/party|guest|cover|people|pax|diners|size/i);
  const branchControl = controls.find(node => node instanceof HTMLSelectElement && /location|branch|restaurant|venue|site/i.test(describe(node)));
  const time = /^\d{1,2}[:.]\d{2}\s*(am|pm)?$/i;
  const slots = [...document.querySelectorAll("button, a, [role=button], [role=radio], label")]
    .filter(node => visible(node) && !node.disabled && node.getAttribute("aria-disabled") !== "true" && !(node instanceof HTMLLabelElement && node.control?.disabled))
    .map(node => clean(node.textContent)).filter(text => time.test(text)).slice(0, 60);
  const blocker = controls.some(node => node.type === "password") ? "login"
    : document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha') ? "captcha"
    : controls.some(node => /^cc-/.test(node.getAttribute("autocomplete") || "")) ? "payment" : null;
  // SevenRooms' own reservation page (opened as its own tab, as venues link to it). Its guests, date and times are
  // buttons, not form fields, so they are read from the widget's own labelled parts. Only the selected day's grid
  // counts: "Other dates with availability" is a separate block and is never read. The year comes from the
  // address (?date=YYYY-MM-DD) and must agree with the day shown; with no date in the address the widget shows
  // today, which is accepted only when the shown day and month are today's.
  if (location.hostname === "www.sevenrooms.com" && /^\/explore\/[a-z0-9_-]+\/reservations\//i.test(location.pathname)) {
    const search = document.querySelector('[role="search"]');
    const pill = id => clean(search?.querySelector(`button[aria-controls="${id}"] span`)?.textContent);
    const guests = /^(\d{1,2}) Guests?$/i.exec(pill("search-pill-guest-popover"));
    const shown = /^(\d{1,2}) ([A-Za-z]{3})$/.exec(pill("search-pill-date-popover"));
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const pad = value => String(value).padStart(2, "0"), today = new Date();
    const param = new URLSearchParams(location.search).get("date") || "";
    const agrees = iso => !!shown && /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number(iso.slice(8)) === Number(shown[1]) && months[Number(iso.slice(5, 7)) - 1] === shown[2].toLowerCase();
    const todayIso = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const date = param ? (agrees(param) ? param : "") : agrees(todayIso) ? todayIso : "";
    const grid = document.querySelector('[data-test="reservation-availability-grid-primary"]');
    const slots = grid ? [...grid.querySelectorAll("button[data-time]")].filter(node => visible(node) && !node.disabled && node.getAttribute("aria-disabled") !== "true").map(node => node.getAttribute("data-time") || "").filter(text => time.test(text)).slice(0, 60) : [];
    const name = clean(document.querySelector('[data-test="venue-information-name"]')?.textContent).slice(0, 120);
    return {
      url: location.href, provider: "sevenrooms", venue: clean(document.querySelector("h1")?.textContent).replace(/\s+-\s+Reservations$/i, "").slice(0, 160), branch: name,
      date, partySize: guests ? guests[1] : "", slots: [...new Set(slots)], blocker,
      soldOut: slots.length === 0 && !!grid === false && [...document.querySelectorAll('[data-test="widget-content"] p, [data-test="widget-content"] span, [role=alert], [role=status]')].some(node => node.children.length === 0 && visible(node) && /\b(no (tables?|availability|times?|slots?|reservations?)\b|fully booked|sold out)/i.test(clean(node.textContent).slice(0, 200))),
    };
  }
  return {
    url: location.href, venue: clean(document.querySelector("h1")?.textContent).slice(0, 160),
    branch: branchControl ? clean(branchControl.selectedOptions[0]?.textContent).slice(0, 120) : clean(document.querySelector("[data-branch]")?.textContent).slice(0, 120),
    date: dateControl ? String(dateControl.value || "") : "", partySize: partyControl ? String(partyControl.value || "") : "", slots, blocker,
    // Sold out only when the page says so in words. An empty list of times alone is never treated as sold out.
    soldOut: slots.length === 0 && [...document.querySelectorAll("p, div, span, li, h2, h3, [role=alert], [role=status]")].some(node => node.children.length === 0 && visible(node) && /\b(no (tables?|availability|times?|slots?) (are |is )?(available|left)?|fully booked|sold out|no availability)\b/i.test(clean(node.textContent).slice(0, 200))),
  };
};
const readAvailability = async tabId => {
  const page = await execute(tabId, captureAvailability);
  return deviceFetch("/api/browser/device/availability", { method: "POST", body: { page } });
};
const inspect = async tabId => {
  const raw = await readForm(tabId, { mode: "read" });
  const snapshot = normalizeSnapshot({ ...raw, tabId });
  const response = await deviceFetch("/api/browser/device/inspect", { method: "POST", body: { snapshot } });
  const localHash = await schemaHash(snapshot);
  if (response.schemaHash !== localHash) throw Error("The inspection schema hash does not match this document.");
  const record = { snapshot, schemaHash: localHash, inspectionId: response.id };
  inspectionByTab.set(tabId, record);
  await persistInspection(tabId, record);
  return { inspectionId: response.id, schemaHash: localHash, fields: snapshot.fields.length, blockers: [...new Set((snapshot.blockers || []).map(item => item.kind))], tabId, recovering: Boolean(await pausedState(tabId)) };
};
const grants = async tabId => {
  const record = await recordFor(tabId); if (!record) throw Error("Inspect this tab before checking approvals.");
  const response = await deviceFetch("/api/browser/device/status");
  return (response.grants || []).filter(grant => grant.status === "approved" && grant.binding?.url === record.snapshot.url && grant.binding?.tabId === tabId && grant.binding?.navigationId === record.snapshot.navigationId && grant.schemaHash === record.schemaHash && expiresAt(grant.expiresAt) > Date.now());
};
const runGrant = async (tabId, grantId) => {
  const record = await recordFor(tabId); if (!record || !grantId) throw Error("Inspect this tab and select an approved grant first.");
  await verifyLiveRecord(tabId, record);
  const grant = await deviceFetch("/api/browser/device/claim", { method: "POST", body: { grantId, binding: bindingFor(record) } });
  if (!Array.isArray(grant?.fields) || !grant.fields.length) throw Error("The claimed grant did not include reviewed fields.");
  const hash = await fieldHash(grant.fields);
  if (!grant || (grant.operation !== "browser.form.fill" && grant.operation !== "browser.form.submit_owned") || grant.schemaHash !== record.schemaHash || grant.fieldHash !== hash || grant.binding?.url !== record.snapshot.url || grant.binding?.tabId !== tabId || grant.binding?.navigationId !== record.snapshot.navigationId || grant.binding?.schemaHash !== record.schemaHash || expiresAt(grant.expiresAt) <= Date.now()) throw Error("The claimed grant is not bound to this exact inspection.");
  const allowed = new Set(record.snapshot.fields.filter(field => !field.manual).map(field => field.id));
  if (!grant.fields.length || grant.fields.some(field => !allowed.has(field.id))) throw Error("The claimed grant contains fields outside this inspection.");
  try {
    await verifyLiveRecord(tabId, record);
    await installNetworkGuard(tabId, grant.id);
    await execute(tabId, installSubmitGuard, [], "MAIN");
    const readback = await readForm(tabId, { mode: "fill", formId: record.snapshot.form.id, grant, expectedSnapshot: record.snapshot });
    if (!Array.isArray(readback.changed)) throw Error("The page did not return a readable fill result.");
    if (await fieldHash(readback.changed) !== hash) throw Error("Read-back values differ from the approved grant.");
    inspectionByTab.set(tabId, { ...record, grant, fieldHash: hash, filled: true });
    await receipt(grant.id, "filled", hash);
    return { operation: grant.operation, fields: readback.changed.length, locked: true };
  } catch (error) { await receipt(grant.id, "failed", hash, error instanceof Error ? error.message : String(error)); throw error; }
};

const submitOwnedFixture = async tabId => {
  const record = await recordFor(tabId), grant = record?.grant, origin = await originFor();
  if (!record?.grant && await pausedState(tabId)) throw Error("A prior claimed action remains paused after a companion restart. Reinspect it and obtain a fresh owner approval; it will not auto-submit.");
  if (!record?.filled || grant?.operation !== "browser.form.submit_owned" || new URL(record.snapshot.url).origin !== origin || new URL(record.snapshot.url).pathname !== "/browser-fixture" || !grant.receiptNonce) throw Error("Only an explicitly approved owned fixture submission can be released.");
  // A navigation after requestSubmit has no reliable browser acknowledgement. The server
  // consumes this unknown device receipt and the owned fixture creates its own durable receipt.
  await receipt(grant.id, "unknown", record.fieldHash, "Owned fixture submission released; navigation outcome is unknown.");
  await removeNetworkGuard(tabId);
  await execute(tabId, ({ grantId, receiptNonce }) => {
    const guard = window.__oronSubmitGuard, form = document.querySelector("form[data-oron-form-id]");
    if (!guard || !(form instanceof HTMLFormElement)) throw Error("The guarded form is no longer available.");
    for (const [name, value] of [["grantId", grantId], ["receiptNonce", receiptNonce]]) {
      let input = form.querySelector(`input[name="${CSS.escape(name)}"]`);
      if (!(input instanceof HTMLInputElement)) { input = document.createElement("input"); input.type = "hidden"; input.name = name; form.append(input); }
      input.value = value;
    }
    guard.allow = true;
    try { guard.originalRequestSubmit.call(form); } finally { guard.allow = false; }
  }, [{ grantId: grant.id, receiptNonce: grant.receiptNonce }], "MAIN");
  return { submitted: true };
};

// The filled tab stays locked (no submit, no network). The owner finishes by hand in a fresh, unguarded tab
// of the same inspected address. Nothing is filled or sent there by the companion.
const openHandoff = async tabId => {
  const record = await recordFor(tabId); if (!record) throw Error("Inspect this tab first.");
  const url = new URL(record.snapshot.url); if (url.protocol !== "https:" && url.origin !== await originFor()) throw Error("Only a secure page can be reopened.");
  const tab = await chrome.tabs.create({ url: url.href, active: true });
  return { tabId: tab.id, url: url.href };
};

chrome.tabs.onRemoved.addListener(tabId => {
  if (relayTabId === tabId) relayTabId = undefined;
  void removeNetworkGuard(tabId);
  void chrome.storage.session.remove(inspectionKey(tabId));
  inspectionByTab.delete(tabId);
});

// ----- Shopping: an observe/act loop. Oron's server decides every step from a read-only page reading. The only
// page changes are choosing a product option the owner picked and one click on the add-to-basket button after the
// owner approved the rechecked price. Nothing here types, signs in, pays, or acts on a challenge page.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const settle = async (tabId, timeout = 20_000) => {
  const until = Date.now() + timeout; await sleep(350);
  // A store can finish loading and then send the tab on to a sign-in or verification page, so the address has to
  // hold still (loaded, same address, for about a second and a half) before the page is read.
  let last = "", stableSince = 0;
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status !== "complete" || tab.url !== last) { last = tab.url; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= 1500) return tab;
    await sleep(200);
  }
  return chrome.tabs.get(tabId);
};
let shopTabId;
const shopTab = async url => {
  if (shopTabId) { try { await chrome.tabs.get(shopTabId); await chrome.tabs.update(shopTabId, { url }); return settle(shopTabId); } catch { shopTabId = undefined; } }
  const tab = await chrome.tabs.create({ url, active: false }); shopTabId = tab.id; return settle(tab.id);
};
// A store without a built-in profile (any generic store, the practice shop) is read with the profile Oron sent for
// this step, and only while the tab is still on that step's own origin.
const shopCapture = async (tabId, task) => {
  const tab = await chrome.tabs.get(tabId), url = new URL(tab.url);
  const profile = merchantForHost(url.host) || (task?.profile && url.origin === task.origin ? task.profile : null);
  const capture = await execute(tabId, captureShopPage, [profile, SHOP_LIMITS]);
  if (!capture || capture.error) throw Error(capture?.error || "The page could not be read.");
  return capture;
};
// Chooses one option the owner picked, the way a person would: set the native select or tick the native radio.
const pageSelectOption = ({ kind, control, value }) => {
  const visible = node => { const rect = node.getBoundingClientRect(), style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; };
  if (document.querySelector("input[type='password'], iframe[src*='captcha' i], iframe[src*='challenge' i]")) return { ok: false, reason: "The page is asking for a sign-in or verification." };
  if (kind === "select") {
    const node = [...document.querySelectorAll("select")].find(item => (item.name || item.id) === control && visible(item));
    const option = node && [...node.options].find(item => item.value === value && !item.disabled);
    if (!node || node.disabled || !option) return { ok: false, reason: "That option is no longer on the page." };
    if (node.value !== value) { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); node.dispatchEvent(new Event("change", { bubbles: true })); }
    return { ok: true };
  }
  if (kind === "radio") {
    const node = [...document.querySelectorAll("input[type='radio']")].find(item => item.name === control && item.value === value && !item.disabled);
    if (!node) return { ok: false, reason: "That option is no longer on the page." };
    if (!node.checked) node.click();
    return { ok: true };
  }
  return { ok: false, reason: "That kind of option needs you." };
};
// One click on the merchant's own add-to-basket button. Refuses anything that is not a plain visible button on a
// page with no sign-in, payment or verification controls.
const pageAddToCart = selectors => {
  const visible = node => { const rect = node.getBoundingClientRect(), style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; };
  if (document.querySelector("input[type='password'], input[autocomplete^='cc-'], input[autocomplete='one-time-code'], iframe[src*='captcha' i], iframe[src*='challenge' i]")) return { clicked: false, reason: "The page is asking for a sign-in, payment or verification." };
  for (const selector of selectors || []) {
    let nodes = []; try { nodes = [...document.querySelectorAll(selector)]; } catch { continue; }
    const node = nodes.find(item => (item instanceof HTMLButtonElement || item instanceof HTMLInputElement && ["submit", "button"].includes(item.type)) && visible(item) && !item.disabled);
    if (node) { node.click(); return { clicked: true }; }
  }
  return { clicked: false, reason: "No add-to-basket button was found." };
};
const shopReport = body => deviceFetch("/api/browser/device/shop-report", { method: "POST", body });
// Runs share one tab, so they take turns: a second run waits for the first to finish.
let shopQueue = Promise.resolve();
const runShopping = sessionId => { const run = shopQueue.then(() => runShoppingSteps(sessionId)); shopQueue = run.catch(() => {}); return run; };
const runShoppingSteps = async sessionId => {
  const done = []; let needsAccess = "";
  for (let step = 0; step < 14; step++) {
    const { task } = await deviceFetch("/api/browser/device/shop-next", { method: "POST", body: sessionId ? { sessionId } : {} });
    if (!task) break;
    const base = { sessionId: task.sessionId, taskId: task.id };
    try {
      if (!(await chrome.permissions.contains({ origins: [`${task.origin}/*`] }))) { needsAccess = task.merchant; await shopReport({ ...base, error: `The companion has no access to ${task.merchant} yet. Allow it in the companion, then run the steps again.` }); done.push(`${task.merchant}: access not granted`); break; }
      let tab = await shopTab(task.url);
      if (new URL(tab.url).origin !== task.origin) throw Error(`${task.merchant} sent the browser to another site.`);
      for (const choice of task.select || []) {
        const picked = await execute(tab.id, pageSelectOption, [choice]);
        if (!picked?.ok) throw Error(picked?.reason || "The option could not be chosen.");
        tab = await settle(tab.id);
      }
      let report = await shopReport({ ...base, capture: await shopCapture(tab.id, task) });
      if (report.act?.type === "add_to_cart") {
        const click = await execute(tab.id, pageAddToCart, [report.act.selectors]);
        if (!click?.clicked) report = await shopReport({ ...base, phase: "post", error: `${click?.reason || "The button could not be pressed."} Nothing was added.` });
        else {
          // The click is never repeated. Whatever happened, the basket page is the evidence.
          await settle(tab.id); tab = await shopTab(report.act.cartUrl);
          report = await shopReport({ ...base, phase: "post", capture: await shopCapture(tab.id, task) });
        }
      }
      done.push(report.summary || task.kind);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try { await shopReport({ ...base, error: message.slice(0, 180) }); } catch { /* the lease will expire */ }
      done.push(`${task.merchant}: ${message}`);
    }
  }
  return { steps: done.length, summary: done.slice(-4).join(" "), needsAccess };
};
const readShopPage = async tabId => {
  const response = await deviceFetch("/api/browser/device/shop-read", { method: "POST", body: { capture: await shopCapture(tabId) } });
  return { ok: response.ok, summary: response.summary };
};
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === "status") {
      const id = await deviceId(), values = await chrome.storage.local.get("deviceToken");
      sendResponse({ deviceId: id, extensionId: chrome.runtime.id, paired: Boolean(values.deviceToken), origin: await originFor() });
      return;
    }
    if (message.type === "pair") {
      const id = await deviceId();
      const response = await siteFetch("/api/browser/device/connect", { method: "POST", body: { code: message.code, deviceId: id, extensionId: chrome.runtime.id } });
      if (!response.token || response.deviceId !== id) throw Error("The pairing response did not bind this device.");
      await chrome.storage.local.set({ deviceToken: response.token }); sendResponse({ paired: true }); return;
    }
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (message.type === "inspect") { if (!active?.id) throw Error("No active tab is available."); sendResponse(await inspect(active.id)); return; }
    if (message.type === "availability") { if (!active?.id) throw Error("No active tab is available."); sendResponse(await readAvailability(active.id)); return; }
    if (message.type === "shop-run") { sendResponse(await runShopping(typeof message.sessionId === "string" ? message.sessionId : "")); return; }
    if (message.type === "shop-read") { if (!active?.id) throw Error("No active tab is available."); sendResponse(await readShopPage(active.id)); return; }
    if (message.type === "observe") { if (!active?.id) throw Error("No active tab is available."); sendResponse(await observe(active.id)); return; }
    const tabId = Number.isSafeInteger(message.tabId) ? message.tabId : active?.id;
    if (!tabId) throw Error("No inspected tab is available.");
    if (message.type === "grants") { sendResponse({ grants: await grants(tabId) }); return; }
    if (message.type === "apply") { sendResponse(await runGrant(tabId, message.grantId)); return; }
    if (message.type === "handoff") { sendResponse(await openHandoff(tabId)); return; }
    if (message.type === "submit-owned") { sendResponse(await submitOwnedFixture(tabId)); return; }
    throw Error("Unknown companion action.");
  })().catch(error => sendResponse({ error: error instanceof Error ? error.message : String(error) }));
  return true;
});
