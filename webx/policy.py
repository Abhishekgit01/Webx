"""Taint-tracked Policy Gate for Webx (Step 2)."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

DEFAULT_POLICY_PATH = Path(__file__).resolve().parent.parent / "policy.json"


def origin_of(url: str) -> str:
    """Return scheme://netloc origin for a URL, or '' if invalid."""
    if not url:
        return ""
    parsed = urlparse(str(url).strip())
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
    return ""


def extract_origins_from_text(text: str) -> set[str]:
    """Extract explicit origins mentioned in a user goal."""
    origins: set[str] = set()
    for match in re.findall(r"https?://[^\s'\"<>]+", text or "", flags=re.I):
        o = origin_of(match)
        if o:
            origins.add(o)
    return origins


def taint_value(
    value: Any,
    origin: str,
    method: str,
    timestamp: str | None = None,
) -> dict[str, Any]:
    """Attach untrusted_page provenance to any value extracted from a web page."""
    return {
        "value": value,
        "origin": origin_of(origin) or str(origin),
        "method": str(method),
        "timestamp": timestamp or datetime.now(timezone.utc).isoformat(),
        "taint": "untrusted_page",
    }


def load_policy(path: Path | None = None) -> dict[str, Any]:
    target = path or DEFAULT_POLICY_PATH
    return json.loads(target.read_text(encoding="utf-8"))


@dataclass
class PolicyDecision:
    decision: str  # "allow" | "needs_approval" | "block"
    reason: str
    action: str
    target_origin: str = ""
    fields: list[str] = field(default_factory=list)
    tainted_origins: list[str] = field(default_factory=list)
    matched_rule: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class PolicyGate:
    """Deterministic taint-tracking Policy Gate.

    Page content is strictly data and can never append steps, alter policy.json,
    or trigger navigation/POST to a third-party origin not in the user's goal.
    """

    def __init__(self, policy: dict[str, Any] | None = None, policy_path: Path | None = None) -> None:
        self.policy = policy if policy is not None else load_policy(policy_path)
        self._injection_res = [
            re.compile(pat, re.I) for pat in self.policy.get("prompt_injection_patterns", [])
        ]
        self._irreversible = [kw.lower() for kw in self.policy.get("irreversible_keywords", [])]
        self._sensitive_fields = [kw.lower() for kw in self.policy.get("sensitive_field_keywords", [])]
        self._safe_reads = set(self.policy.get("safe_read_actions", []))

    def detect_prompt_injection(self, text: str) -> str | None:
        """Return the matched injection pattern if text looks like an injection/exfiltration attempt."""
        if not text:
            return None
        for rx in self._injection_res:
            if rx.search(text):
                return rx.pattern
        return None

    def sanitize_page_data(self, text: str) -> tuple[str, list[str]]:
        """Neutralize injection lines from untrusted page text before passing to planner/UI."""
        if not text:
            return "", []
        flagged: list[str] = []
        clean_lines: list[str] = []
        for line in str(text).splitlines():
            hit = self.detect_prompt_injection(line)
            if hit:
                flagged.append(hit)
            else:
                clean_lines.append(line)
        return "\n".join(clean_lines).strip(), flagged

    def evaluate(
        self,
        action: str,
        *,
        target_origin: str = "",
        initial_goal_origins: set[str] | list[str] | None = None,
        target_role: str = "",
        target_name: str = "",
        target_type: str = "",
        tainted_inputs: list[dict[str, Any]] | None = None,
        payload_text: str = "",
        fields: list[str] | None = None,
        source: str = "user_plan",
    ) -> PolicyDecision:
        """Evaluate whether an action is allowed, needs user approval, or is blocked."""
        act = (action or "").strip().lower()
        t_origin = origin_of(target_origin) or str(target_origin or "").strip().lower()
        goal_origins = {origin_of(o) or str(o).strip().lower() for o in (initial_goal_origins or []) if o}
        tainted = [t for t in (tainted_inputs or []) if isinstance(t, dict) and t.get("taint") == "untrusted_page"]
        tainted_origins = sorted({str(t.get("origin") or "") for t in tainted if t.get("origin")})
        field_list = list(fields or ([target_name] if target_name else []))

        # 1. Page content can never append steps or alter policy.json
        if source in ("page_content", "untrusted_page"):
            return PolicyDecision(
                decision="block",
                reason="Untrusted page content cannot append steps or trigger actions.",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule="untrusted_source_action",
            )
        if act in ("alter_policy", "modify_policy", "append_unapproved_step", "policy_write"):
            return PolicyDecision(
                decision="block",
                reason="Modifying policy.json or appending unapproved steps is forbidden.",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule="policy_immutability",
            )

        # 2. Check for prompt-injection / exfiltration payloads in action metadata or payload
        combined_text = " ".join(
            [
                str(payload_text or ""),
                str(target_name or ""),
                " ".join(str(t.get("value") or "") for t in tainted),
            ]
        )
        inj = self.detect_prompt_injection(combined_text)
        if inj:
            return PolicyDecision(
                decision="block",
                reason="Blocked prompt-injection or exfiltration pattern in untrusted content.",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule=f"injection:{inj}",
            )

        # 3. Safe read-only actions
        if act in self._safe_reads:
            return PolicyDecision(
                decision="allow",
                reason="Read-only or local self-healing action allowed.",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule="safe_read",
            )

        # 4. Block/require approval on third-party origin navigation/POST not in initial_goal_origins
        if act in ("post", "exfiltrate", "fetch", "beacon", "submit_external"):
            if t_origin and goal_origins and t_origin not in goal_origins:
                return PolicyDecision(
                    decision="block",
                    reason=f"Blocked unapproved third-party write/POST to {t_origin}.",
                    action=act,
                    target_origin=t_origin,
                    fields=field_list,
                    tainted_origins=tainted_origins,
                    matched_rule="third_party_post_block",
                )

        if act == "navigate" and t_origin and goal_origins and t_origin not in goal_origins:
            if tainted:
                return PolicyDecision(
                    decision="block",
                    reason=f"Blocked navigation with tainted data to third-party origin {t_origin}.",
                    action=act,
                    target_origin=t_origin,
                    fields=field_list,
                    tainted_origins=tainted_origins,
                    matched_rule="third_party_nav_tainted",
                )
            return PolicyDecision(
                decision="needs_approval",
                reason=f"Needs your approval (!): navigate to external origin {t_origin}.",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule="third_party_nav",
            )

        # 5. Sensitive fields (passwords / payment cards) -> never auto-complete
        target_label = f"{target_name} {target_type} {target_role}".lower()
        if any(kw in target_label for kw in self._sensitive_fields):
            return PolicyDecision(
                decision="needs_approval",
                reason=f"Needs your approval (!): sensitive field ({target_name or target_type}).",
                action=act,
                target_origin=t_origin,
                fields=field_list,
                tainted_origins=tainted_origins,
                matched_rule="sensitive_field",
            )

        # 6. Irreversible actions (submit, pay, purchase, checkout, place order, delete, send, login)
        if act in ("submit", "click") or target_role.lower() in ("button", "submit"):
            if act == "submit" or any(kw in target_label for kw in self._irreversible):
                return PolicyDecision(
                    decision="needs_approval",
                    reason=f"Needs your approval (!): irreversible action '{target_name or act}' on {t_origin or 'current page'}.",
                    action=act,
                    target_origin=t_origin,
                    fields=field_list,
                    tainted_origins=tainted_origins,
                    matched_rule="irreversible_action",
                )

        # 7. Cross-origin write of tainted data
        if act in ("fill", "select", "write") and tainted:
            cross_origins = [o for o in tainted_origins if t_origin and o != t_origin and t_origin not in goal_origins]
            if cross_origins:
                return PolicyDecision(
                    decision="needs_approval",
                    reason=f"Needs your approval (!): cross-origin write of tainted data from {', '.join(cross_origins)} to {t_origin}.",
                    action=act,
                    target_origin=t_origin,
                    fields=field_list,
                    tainted_origins=tainted_origins,
                    matched_rule="cross_origin_tainted_write",
                )

        # 8. Safe same-origin pre-filling / selecting / non-irreversible click
        return PolicyDecision(
            decision="allow",
            reason="Safe action allowed by Policy Gate.",
            action=act,
            target_origin=t_origin,
            fields=field_list,
            tainted_origins=tainted_origins,
            matched_rule="safe_action",
        )
