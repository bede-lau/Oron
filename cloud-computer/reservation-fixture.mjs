import { randomUUID } from "node:crypto";

export function reservationFixture() {
  const receipt = `TEST-${randomUUID().slice(0, 8).toUpperCase()}`;
  return {
    prompt: "Take a screenshot first. In the already open Oron reservation test page, click Confirm test reservation exactly once. Stop after the receipt appears.",
    permit(action, { width, height }) {
      return action.type === "screenshot" || action.type === "wait" || (
        action.type === "click" && action.button === "left" &&
        Number.isInteger(action.x) && Number.isInteger(action.y) &&
        action.x >= 0 && action.x < width && action.y >= 0 && action.y < height
      );
    },
    evidence(json) {
      const state = JSON.parse(json);
      return state.receipt === receipt && state.count === 1 ? { receipt, count: 1 } : null;
    },
    serverSource: `
from http.server import BaseHTTPRequestHandler, HTTPServer
import json

receipt = ${JSON.stringify(receipt)}
count = 0
page = """<!doctype html><meta charset="utf-8"><title>Oron reservation test</title>
<main style="font:24px system-ui;margin:84px">
  <h1>Oron reservation test</h1>
  <p>Fixture Bistro · 2 people · 18:30</p>
  <button style="font:24px system-ui;padding:18px" id="confirm">Confirm test reservation</button>
  <p id="receipt" role="status"></p>
</main>
<script>
document.querySelector('#confirm').addEventListener('click', async (event) => {
  event.currentTarget.disabled = true
  const response = await fetch('/confirm', { method: 'POST' })
  const receipt = await response.json()
  document.querySelector('#receipt').textContent = 'Receipt: ' + receipt.receipt
})
</script>"""

class Handler(BaseHTTPRequestHandler):
    def reply(self, status, content_type, body):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        if self.path == '/state':
            self.reply(200, 'application/json', json.dumps({'receipt': receipt if count else None, 'count': count}))
        elif self.path == '/':
            self.reply(200, 'text/html; charset=utf-8', page)
        else:
            self.reply(404, 'text/plain', '')

    def do_POST(self):
        global count
        if self.path != '/confirm':
            self.reply(404, 'text/plain', '')
            return
        count += 1
        self.reply(200 if count == 1 else 409, 'application/json', json.dumps({'receipt': receipt}))

HTTPServer(('127.0.0.1', 8765), Handler).serve_forever()
`,
  };
}
