import test from "node:test";
import assert from "node:assert/strict";
import { requestsSupportedAction } from "../lib/oron/action-preparation.ts";

test("email and linked-resource research language cannot create an external action draft", () => {
  const message = "From my Gmail, use email with subject ‘sent on 16 October’. Follow links for model IDs and cite the email config.";
  assert.ok(message.split(/\s+/).length < 90);
  assert.equal(requestsSupportedAction(message), false);
});

test("noun email, read-only, quoted, and negated language are not action requests", () => {
  for (const message of [
    "Email is the evidence source for this answer.",
    "Read my emails and explain how to send a calendar invitation.",
    "Send me the exact links from the email.",
    "Reply with a summary of the Gmail results.",
    "The note says ‘Send email to Ada’; what does it mean?",
    "Do not send email to Ada.",
    "Please do not create a calendar event.",
  ]) assert.equal(requestsSupportedAction(message), false, message);
});

test("imperative supported-action requests are recognized for review-only drafting", () => {
  for (const message of [
    "Send email to ada@example.test.",
    "Email Ada about the release.",
    "Please create a calendar event tomorrow at 10.",
    "Draft an email to Ada, but do not send it.",
    "Append these notes to Notion.",
    "Can you update the Notion project page?",
  ]) assert.equal(requestsSupportedAction(message), true, message);
});

 test("explicit calendar preparation creates a review intent",()=>{assert.equal(requestsSupportedAction("Prepare one calendar event for review only; do not execute it."),true);});

 test("email headers and search results are read outputs",()=>{assert.equal(requestsSupportedAction("Send the email headers from my Gmail."),false);assert.equal(requestsSupportedAction("Send email search results from Gmail."),false);});

 test("writing a summary is not an email draft",()=>{assert.equal(requestsSupportedAction("Write a concise summary of my latest email."),false);assert.equal(requestsSupportedAction("Prepare a summary of my calendar events."),false);});
