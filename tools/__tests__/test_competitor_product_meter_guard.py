"""The product arm's cost meter must refuse a malformed usage block.

## Why this is a real defect and not a defensive guard

`tools/competitor-product.mjs` is how the `cortex-product` arm prices itself in the
same-harness tables (note 18). Its `chatClient` used to do:

    meter.promptTokens += Number(usage.prompt_tokens ?? 0);
    meter.completionTokens += Number(usage.completion_tokens ?? 0);

`Number()` coerces silently. A relay that returns `{"prompt_tokens": "abc"}` makes
the total `NaN`, which `JSON.stringify` writes as `null` in the artifact's cost
column -- the same bytes the harness prints as "not measured", so a broken bill
reads as an unmeasured one. A negative count makes the most expensive system in
the table look like it earned credit.

The repo already settled this question twice: `cortex-ai/src/usage.ts`'s
`parseUsage` returns `undefined` unless both counts are non-negative integers,
and `sut-cost-report.mjs`'s `efficiency()` refuses a non-finite or non-positive
token total. The meter was the one place that still coerced.

## What the test drives

A local HTTP stand-in answers both channels, but the chat reply carries a
malformed `usage` block. The fixture is the SAME one a real wiring run uses
(`product-arm-smoke.mjs`), so the assertion is about the meter the harness reads,
not about a construct the test invented.

The three assertions separate the three states a reader must be able to tell
apart: a poisoned total (`null`/negative), a genuine zero, and an unpriced call.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "product-arm-smoke.mjs"
DIMENSIONS = 1024


def _malformed_handler() -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802 -- the stdlib's spelling
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length) or b"{}")
            if self.path.endswith("/embeddings"):
                inputs = body.get("input") or []
                payload = {
                    "data": [
                        {"index": at, "embedding": [((at + step) % 7) / 7 for step in range(DIMENSIONS)]}
                        for at, _ in enumerate(inputs)
                    ]
                }
            else:
                # The two malformed shapes that used to poison the meter: a string
                # that Number() turns into NaN, and a negative count.
                payload = {
                    "choices": [{"message": {"role": "assistant", "content": "Answer: Porto"}}],
                    "usage": {"prompt_tokens": "abc", "completion_tokens": -5},
                }
            encoded = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def log_message(self, *_args: object) -> None:
            """Silence: the test's output is the assertion, not a request log."""

    return Handler


def _run_arm() -> dict[str, object]:
    recorder_server = ThreadingHTTPServer(("127.0.0.1", 0), _malformed_handler())
    thread = threading.Thread(target=recorder_server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{recorder_server.server_port}/v1"
        node = shutil.which("node")
        assert node is not None, "node is not on PATH"
        result = subprocess.run(
            [node, str(FIXTURE)],
            cwd=REPO,
            env={
                "PATH": f"{Path(node).parent}:/usr/local/bin:/usr/bin:/bin",
                "HOME": str(Path.home()),
                "SUT_LLM_BASE_URL": base,
                "SUT_LLM_API_KEY": "unused-by-the-stand-in",
                "SUT_LLM_MODEL": "deepseek-chat",
                "ZHIPU_API_KEY": "unused-by-the-stand-in",
                "ZHIPU_EMBED_BASE_URL": base,
                "ZHIPU_EMBED_MODEL": "embedding-3",
                "ZHIPU_EMBED_DIMENSIONS": str(DIMENSIONS),
            },
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout.strip().splitlines()[-1])["usage"]
    finally:
        recorder_server.shutdown()
        recorder_server.server_close()
        thread.join(timeout=10)


def test_a_malformed_usage_block_is_not_written_as_null_or_a_negative_cost() -> None:
    usage = _run_arm()
    # A poisoned NaN used to serialize as JSON null. A non-negative integer is the
    # only shape the cost column may divide by.
    assert isinstance(usage["promptTokens"], int), usage
    assert usage["promptTokens"] >= 0, usage
    assert isinstance(usage["completionTokens"], int), usage
    assert usage["completionTokens"] >= 0, usage


def test_a_refused_block_is_counted_as_unpriced_not_as_a_free_call() -> None:
    usage = _run_arm()
    # The malformed block arrived, so the run must be able to say "the bill for
    # this call is unknown" rather than silently contributing zero. This is the
    # same distinction usage.ts draws with `unpricedCalls`.
    assert usage["unpricedCalls"] >= 1, usage
