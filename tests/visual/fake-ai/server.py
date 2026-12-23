# SPDX-License-Identifier: Apache-2.0
"""A fake AI provider for the visual check: it gives the Qurioz page an answer.

CHOps talks to it as an Ollama server (the OpenAI chat completions API).
It does not read the question. It answers the intent check with DATABASE and
every other prompt with the same SQL query on the fake data.

Run: python3 tests/visual/fake-ai/server.py --port 11434
"""

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ANSWER_SQL = """SELECT
    user_id,
    uniqExact(session_id) AS sessions,
    count() AS events,
    round(avg(latency_ms)) AS avg_latency_ms
FROM analytics.events
GROUP BY user_id
ORDER BY sessions DESC
LIMIT 10"""


def answer_for(prompt):
    if "intent classifier" in prompt:
        return "DATABASE"
    return ANSWER_SQL


class FakeAiHandler(BaseHTTPRequestHandler):
    def send_json(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        # The list of models, for the Ollama form on the AI API Keys page.
        self.send_json({"models": [{"name": "fake-model"}], "data": [{"id": "fake-model", "object": "model"}]})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        request = json.loads(self.rfile.read(length) or b"{}")
        prompt = " ".join(str(message.get("content", "")) for message in request.get("messages", []))
        self.send_json({
            "id": "fake-1",
            "object": "chat.completion",
            "created": 0,
            "model": request.get("model", "fake-model"),
            "choices": [{"index": 0, "message": {"role": "assistant", "content": answer_for(prompt)}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
        })

    def log_message(self, format, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Fake AI provider for the CHOps visual check")
    parser.add_argument("--port", type=int, default=11434)
    port = parser.parse_args().port
    print(f"Fake AI listens on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), FakeAiHandler).serve_forever()


if __name__ == "__main__":
    main()
