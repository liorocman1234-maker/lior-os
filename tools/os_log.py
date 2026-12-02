# -*- coding: utf-8 -*-
"""os_log: one line from any tool into Lior OS (os.liorochman.com).

Usage (from any script / skill / shell):
  python ~/.claude/os/os_log.py --tool carousel-gate --summary "קרוסלה X עברה 0 FAIL" --link "C:\\...\\out"
  python ~/.claude/os/os_log.py --tool call-log --summary "שיחה עם שירה התקיימה" --kpi calls_held --delta 1
  python ~/.claude/os/os_log.py --tool lost-leads --summary "3 לידים" --waiting "לאשר 2 טיוטות" --due 2026-12-03
Options: --status ok|fail  --dept N  --kpi center_dates|hitech|calls_held|closes  --delta N  --note TEXT
Never blocks the calling tool: on any error the line is queued in ~/.claude/os/queue.jsonl and sent next time.
Privacy: no phones, emails or transcripts in summary/waiting. First name at most.
"""
import argparse, json, os, sys, urllib.request

HOME = os.path.expanduser("~")
TOK = os.path.join(HOME, ".claude", "secrets", "lior_os_tokens.env")
QUEUE = os.path.join(HOME, ".claude", "os", "queue.jsonl")


def cfg():
    env = {}
    with open(TOK, encoding="utf-8") as f:
        for line in f:
            if "=" in line:
                k, v = line.strip().split("=", 1)
                env[k] = v
    return env["OS_INGEST_URL"], env["OS_TOKEN_LOCAL"]


def send(url, token, payload):
    req = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), method="POST",
                                 headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8") or "{}")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--tool", required=True)
    p.add_argument("--summary", default="")
    p.add_argument("--status", default="ok", choices=["ok", "fail"])
    p.add_argument("--link", default="")
    p.add_argument("--dept", type=int)
    p.add_argument("--waiting", default="")
    p.add_argument("--due", default="")
    p.add_argument("--kpi", default="")
    p.add_argument("--delta", type=int, default=0)
    p.add_argument("--note", default="")
    a = p.parse_args()
    payload = {"action": "log", "tool": a.tool, "summary": a.summary, "status": a.status}
    for k, v in (("link", a.link), ("dept", a.dept), ("waiting", a.waiting), ("waiting_due", a.due),
                 ("kpi", a.kpi), ("kpi_delta", a.delta), ("kpi_note", a.note)):
        if v:
            payload[k] = v
    try:
        url, token = cfg()
        # flush older queued lines first
        if os.path.exists(QUEUE):
            pending = [json.loads(l) for l in open(QUEUE, encoding="utf-8") if l.strip()]
            os.remove(QUEUE)
            for old in pending:
                try:
                    send(url, token, old)
                except Exception:
                    with open(QUEUE, "a", encoding="utf-8") as q:
                        q.write(json.dumps(old, ensure_ascii=False) + "\n")
        res = send(url, token, payload)
        print("os_log ok" + ("" if res.get("registered") else " (tool not in registry yet)"))
    except Exception as e:  # never break the calling tool
        os.makedirs(os.path.dirname(QUEUE), exist_ok=True)
        with open(QUEUE, "a", encoding="utf-8") as q:
            q.write(json.dumps(payload, ensure_ascii=False) + "\n")
        print("os_log queued (" + str(e)[:80] + ")", file=sys.stderr)


if __name__ == "__main__":
    main()
