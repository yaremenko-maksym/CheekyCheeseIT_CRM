#!/usr/bin/env python3
"""Post-deploy smoke check (audit F3): look at production from OUTSIDE.

Runs on the GitHub runner after the `deploy` job succeeded, through the same
public path a user takes (DNS, Cloudflare, nginx), with NO credentials. It
complements, and does not repeat, the VPS-side checks in
deploy-stack-on-vps.sh (those talk to 127.0.0.1 and never cross Cloudflare).

Checks, each reported as one line:
  landing        LANDING_URL answers 200 text/html carrying the brand marker
  crm_shell      CRM_URL/ answers 200 text/html carrying the SPA mount point
  health         CRM_URL/api/health answers status "ok" and reports the
                 deployed commit; polled SMOKE_HEALTH_TRIES times because the
                 edge may lag the origin for a moment after a restart
  ready          CRM_URL/api/health/ready answers 200 status "ok": the API
                 reaches its database (the public health route does not)
  protected_401  CRM_URL/api/auth/me with no cookie answers 401 with the JSON
                 error body (statusCode 401 + a message)
  assets         every same-origin script / modulepreload / stylesheet / icon /
                 manifest the served index.html references answers 200 with a
                 content type that fits its extension and no HTML body (the
                 SPA fallback answers 200 text/html for a missing file); zero
                 assets, or no script, is a failure

A Cloudflare challenge page is reported as `cloudflare_challenge`, separate
from an origin failure, because the fix is a WAF rule and not the deploy. A
page whose redirects end on another scheme or host is `redirect_off_origin`.

One wall-clock limit (SMOKE_DEADLINE) covers the whole run, retries included,
and stays under the job's timeout-minutes: a job timeout alerts only as
`Post-deploy smoke (timed out)`, with no check named, so expiry is reported
as FAIL deadline, exit 1.

Output: response bodies are never printed (only status codes, content types,
public asset paths and counts). The last line is
  SMOKE_RESULT=pass|fail checks=N failed=M assets_checked=A assets_external=E
Exit: 0 pass, 1 a check failed, 2 configuration error.

Env:
  EXPECTED_COMMIT             required, 7-40 hex: the deployed image tag
  CRM_URL                     default https://app.cheekycheese.tech
  LANDING_URL                 default https://cheekycheese.tech/
  SMOKE_HEALTH_TRIES          default 10
  SMOKE_HEALTH_INTERVAL       seconds between tries, default 15
  SMOKE_TIMEOUT               per-request seconds, default 20
  SMOKE_DEADLINE              seconds for the whole run, default 420 (the
                              smoke job's timeout-minutes is 10)
  SMOKE_ALLOW_UNKNOWN_COMMIT  "1" on a rollback run: an older image may
                              report commit "unknown"
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

ASSET_RELS = {"stylesheet", "modulepreload", "preload", "icon", "apple-touch-icon", "manifest", "mask-icon"}
# extension -> accepted content types (prefix match on the media type)
TYPES = {
    ".js": ("application/javascript", "text/javascript"),
    ".mjs": ("application/javascript", "text/javascript"),
    ".css": ("text/css",),
    ".svg": ("image/svg+xml",),
    ".png": ("image/png",),
    ".ico": ("image/x-icon", "image/vnd.microsoft.icon"),
    ".webmanifest": ("application/manifest+json", "application/json"),
    ".json": ("application/json", "application/manifest+json"),
    ".woff2": ("font/woff2",),
    ".woff": ("font/woff",),
    ".webp": ("image/webp",),
    ".jpg": ("image/jpeg",),
    ".jpeg": ("image/jpeg",),
}
CHALLENGE_MARKERS = (b"just a moment", b"cf-chl", b"challenge-platform")

failures = 0
checks = 0
DEADLINE = time.monotonic() + float(os.environ.get("SMOKE_DEADLINE", "420"))


class DeadlineReached(Exception):
    pass


def remaining():
    left = DEADLINE - time.monotonic()
    if left <= 0:
        raise DeadlineReached()
    return left


def report(name, ok, detail=""):
    global failures, checks
    checks += 1
    if ok:
        print(f"ok   {name}{': ' + detail if detail else ''}")
        return
    failures += 1
    print(f"FAIL {name}: {detail}")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::error title=Post-deploy smoke::{name}: {detail}")


class Response:
    def __init__(self, status, ctype, body, headers, error):
        self.status, self.ctype, self.body, self.headers, self.error = status, ctype, body, headers, error

    @property
    def media(self):
        return self.ctype.split(";", 1)[0].strip().lower()

    def challenged(self):
        if self.headers.get("cf-mitigated", "").lower() == "challenge":
            return True
        if self.status in (403, 429, 503):
            low = self.body[:20000].lower()
            return any(m in low for m in CHALLENGE_MARKERS)
        return False

    def problem(self, want_status):
        """A short reason string, or '' when the status is the wanted one."""
        if self.error:
            return self.error
        if self.challenged():
            return "cloudflare_challenge"
        if self.status != want_status:
            return f"http_{self.status}"
        return ""


def fetch(url, tmp, follow=False):
    timeout = f"{min(float(os.environ.get('SMOKE_TIMEOUT', '20')), remaining()):.1f}"
    body_f, head_f = os.path.join(tmp, "body"), os.path.join(tmp, "head")
    for f in (body_f, head_f):
        if os.path.exists(f):
            os.remove(f)
    cmd = ["curl", "-sS", "--max-time", timeout, "-H", "Cache-Control: no-cache",
           "-o", body_f, "-D", head_f, "-w", "%{http_code}\n%{content_type}\n%{url_effective}"]
    if follow:
        cmd += ["-L", "--max-redirs", "3"]
    proc = subprocess.run(cmd + [url], capture_output=True, text=True)
    if proc.returncode != 0:
        # curl's own message names the failure class (DNS, TLS, timeout); it never
        # carries a response body.
        remaining()  # a request cut short by the deadline is a deadline, not a curl failure
        return Response(0, "", b"", {}, f"curl_exit_{proc.returncode}")
    code, ctype, final = (proc.stdout.split("\n") + ["", ""])[:3]
    body = open(body_f, "rb").read() if os.path.exists(body_f) else b""
    headers = {}
    if os.path.exists(head_f):
        for line in open(head_f, encoding="latin-1").read().splitlines():
            k, sep, v = line.partition(":")
            if sep:
                headers[k.strip().lower()] = v.strip()
    try:
        status = int(code)
    except ValueError:
        status = 0
    error = ""
    if follow and (urlparse(final).scheme, urlparse(final).netloc) != (urlparse(url).scheme, urlparse(url).netloc):
        error = "redirect_off_origin"
    return Response(status, ctype.strip(), body, headers, error)


def check_page(name, url, marker, tmp):
    r = fetch(url, tmp, follow=True)
    why = r.problem(200)
    if not why and r.media != "text/html":
        why = f"content_type {r.media or 'none'}"
    if not why and marker.lower().encode() not in r.body.lower():
        why = "marker_missing"
    report(name, not why, why)
    return r if not why else None


def commit_matches(reported, expected, allow_unknown):
    reported = str(reported or "").lower()
    if reported == "unknown":
        return allow_unknown
    if not re.fullmatch(r"[0-9a-f]{7,40}", reported):
        return False
    return reported.startswith(expected) or expected.startswith(reported)


def check_health(crm, expected, tmp):
    tries = max(1, int(os.environ.get("SMOKE_HEALTH_TRIES", "10")))
    interval = float(os.environ.get("SMOKE_HEALTH_INTERVAL", "15"))
    allow_unknown = os.environ.get("SMOKE_ALLOW_UNKNOWN_COMMIT") == "1"
    why = "not_run"
    for attempt in range(1, tries + 1):
        r = fetch(crm + "/api/health", tmp)
        why = r.problem(200)
        if not why:
            try:
                data = json.loads(r.body)
            except ValueError:
                data = None
            if not isinstance(data, dict):
                why = "not_json"
            elif data.get("status") != "ok":
                why = "status_not_ok"
            elif not commit_matches(data.get("commit"), expected, allow_unknown):
                why = "commit_mismatch"
        if not why:
            report("health", True, f"attempt {attempt}/{tries}")
            return
        if attempt < tries:
            time.sleep(min(interval, remaining()))
    report("health", False, f"{why} after {tries} attempts")


def check_ready(crm, tmp):
    r = fetch(crm + "/api/health/ready", tmp)
    why = r.problem(200)
    if not why:
        try:
            data = json.loads(r.body)
        except ValueError:
            data = None
        if not isinstance(data, dict):
            why = "not_json"
        elif data.get("status") != "ok":
            why = "status_not_ok"
    report("ready", not why, why)


def check_protected(crm, tmp):
    r = fetch(crm + "/api/auth/me", tmp)
    why = r.problem(401)
    if not why and r.media != "application/json":
        why = f"content_type {r.media or 'none'}"
    if not why:
        try:
            data = json.loads(r.body)
        except ValueError:
            data = None
        if not (isinstance(data, dict) and data.get("statusCode") == 401 and isinstance(data.get("message"), str)):
            why = "error_envelope_missing"
    report("protected_401", not why, why)


class AssetParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []  # (kind, ref)

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag == "script" and a.get("src"):
            self.refs.append(("script", a["src"]))
        elif tag == "link" and a.get("href"):
            rels = set(a.get("rel", "").lower().split())
            if rels & ASSET_RELS:
                self.refs.append(("link", a["href"]))


def check_assets(crm, index, tmp):
    parser = AssetParser()
    parser.feed(index.body.decode("utf-8", "replace"))
    base = urlparse(crm)
    seen, same, external, scripts = set(), [], 0, 0
    for kind, ref in parser.refs:
        if ref.startswith(("data:", "blob:")):
            continue
        url = urljoin(crm + "/", ref)
        u = urlparse(url)
        if (u.scheme, u.netloc) != (base.scheme, base.netloc):
            external += 1
            continue
        if url in seen:
            continue
        seen.add(url)
        same.append(url)
        scripts += kind == "script"
    bad = 0
    for url in same:
        path = urlparse(url).path
        ext = os.path.splitext(path.lower())[1]
        r = fetch(url, tmp)
        why = r.problem(200)
        if not why and ext not in (".html", ".htm"):
            head = r.body.lstrip()[:64].lower()
            if head.startswith((b"<!doctype html", b"<html")) or r.media == "text/html":
                why = "html_body"
        if not why:
            want = TYPES.get(ext)
            if want and not r.media.startswith(want):
                why = f"content_type {r.media or 'none'}"
        if why:
            bad += 1
            print(f"     asset {path}: {why}")
    stats = f"assets_checked={len(same)} assets_external={external}"
    if not same:
        report("assets", False, f"zero_assets ({stats})")
    elif not scripts:
        report("assets", False, f"no_script ({stats})")
    else:
        report("assets", bad == 0, f"{bad} failed ({stats})" if bad else stats)
    return stats


def main():
    expected = os.environ.get("EXPECTED_COMMIT", "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{7,40}", expected):
        print("CONFIG: EXPECTED_COMMIT must be 7-40 hex characters (the deployed image tag)", file=sys.stderr)
        return 2
    crm = os.environ.get("CRM_URL", "https://app.cheekycheese.tech").rstrip("/")
    landing = os.environ.get("LANDING_URL", "https://cheekycheese.tech/")
    stats = "assets_checked=0 assets_external=0"
    with tempfile.TemporaryDirectory() as tmp:
        try:
            check_page("landing", landing, "CheekyCheese", tmp)
            index = check_page("crm_shell", crm + "/", 'id="root"', tmp)
            check_health(crm, expected, tmp)
            check_ready(crm, tmp)
            check_protected(crm, tmp)
            if index is None:
                report("assets", False, "crm_shell_unavailable")
            else:
                stats = check_assets(crm, index, tmp)
        except DeadlineReached:
            report("deadline", False, f"wall-clock limit of {os.environ.get('SMOKE_DEADLINE', '420')}s reached")
    result = "pass" if failures == 0 else "fail"
    print(f"SMOKE_RESULT={result} checks={checks} failed={failures} {stats}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
