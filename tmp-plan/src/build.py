#!/usr/bin/env python3
"""Build Product_Plan_AR.pdf from src/plan.html.
Requires: pip install weasyprint  (fonts: Noto Sans Arabic, Noto Kufi Arabic, DejaVu Sans Mono)
"""
import html as _html, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT / "plan.html"
OUT_HTML = ROOT.parent / "build" / "plan_built.html"
OUT_PDF = ROOT.parent / "Product_Plan_AR_v1.3.pdf"

ROWS = [
 ("CLIENTS", "Claude (all plans)  ·  ChatGPT Business / Enterprise only"),
 ("",        "HTTPS  +  OAuth 2.1  +  tokens bound to this resource"),
 ("EDGE",    "Caddy :443 — TLS, rate limit, access log"),
 ("CONTROL", "Next.js (site · dashboard · API) + Fastify (WSS · MCP · OAuth)"),
 ("",        "Postgres (state)          Redis (presence, queues, limits)"),
 ("TUNNEL",  "WSS /agent  <--  agent dials OUT, no inbound port, NAT ok"),
 ("AGENT",   "Windows tray app (.NET) — fs · exec · screenshot · UIA"),
 ("TARGET",  "files · processes · desktop session"),
]

def diagram() -> str:
    body = []
    for tag, text in ROWS:
        left = f"{tag:<9}" if tag else " " * 9
        body.append(f"{left}{text}")
    width = max(len(r) for r in body) + 4          # 2 spaces of padding each side
    out = ["┌" + "─" * (width - 2) + "┐"]
    for row in body:
        out.append("│ " + row.ljust(width - 4) + " │")
    out.append("└" + "─" * (width - 2) + "┘")
    return "\n".join(out)

def main() -> int:
    html = SRC.read_text(encoding="utf-8")
    if "{{DIAGRAM}}" not in html:
        print("warning: diagram placeholder not found", file=sys.stderr)
    html = html.replace("{{DIAGRAM}}", _html.escape(diagram()))
    OUT_HTML.parent.mkdir(parents=True, exist_ok=True)
    OUT_HTML.write_text(html, encoding="utf-8")

    from weasyprint import HTML
    doc = HTML(string=html, base_url=str(SRC.parent)).render()
    doc.write_pdf(str(OUT_PDF))
    print(f"pages={len(doc.pages)}  pdf={OUT_PDF}  size={OUT_PDF.stat().st_size}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
