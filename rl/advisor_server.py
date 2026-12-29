"""Localhost NDJSON TCP Inference & Online-Search Server (`rl/advisor_server.py`).

Allows any external client (e.g. an offline packet sender in Python / C# / Go / Node)
to query `LiveAdvisorEngine` (dual sports/wild V6 models + online tree search + live BP)
over `127.0.0.1:17789` using newline-delimited JSON without reloading PyTorch/Node per turn.

Protocol (one JSON object per line, UTF-8):
  -> {"cmd": "ping"}
  <- {"ok": true, "model": {...}, "search": {...}}

  -> {"cmd": "advise", "battle": {...}, "top_k": 4, "rule_mode": "sports", "search": "1ply", "bp_opp_pool": [...]}
  <- {"ok": true, "advice": {...}, "top1": {...}}

  -> {"cmd": "advise_bp", "bp": {...}}
  <- {"ok": true, "bp_advice": {...}}

  -> {"cmd": "set_search", "preset": "1ply", "num_worlds": 2, "time_budget_ms": 1500}
  <- {"ok": true, "search": {...}}

  -> {"cmd": "set_rule_mode", "rule_mode": "wild"}
  <- {"ok": true, "rule_mode": "wild"}
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import socketserver
import sys
import threading
from typing import Any

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from advisor_config import DEFAULT_CKPT, DEFAULT_WILD_CKPT
from bp_engine import LiveBPAdvisor
from capture_translator import LiveAdvisorEngine
from search_engine import SearchConfig


def handle_advisor_request(
    req: dict[str, Any],
    engine: LiveAdvisorEngine,
    bp_advisor: LiveBPAdvisor | None = None,
) -> dict[str, Any]:
    cmd = str(req.get("cmd") or "").strip().lower()
    if cmd == "ping":
        sc = engine.search_config
        return {
            "ok": True,
            "model": engine.model_summary(),
            "search": {
                "mode": sc.mode,
                "num_worlds": sc.num_worlds,
                "time_budget_ms": sc.time_budget_ms,
            },
        }

    if cmd == "set_rule_mode":
        mode = engine.set_rule_mode(req.get("rule_mode"))
        return {"ok": True, "rule_mode": mode}

    if cmd == "set_search":
        preset = str(req.get("preset") or req.get("mode") or "off")
        nw = req.get("num_worlds")
        tb = req.get("time_budget_ms")
        sc = engine.set_search_config(
            SearchConfig.from_preset(
                preset,
                num_worlds=int(nw) if nw is not None else None,
                time_budget_ms=float(tb) if tb is not None else None,
            )
        )
        return {
            "ok": True,
            "search": {
                "mode": sc.mode,
                "num_worlds": sc.num_worlds,
                "time_budget_ms": sc.time_budget_ms,
            },
        }

    if cmd == "advise_bp":
        if bp_advisor is None:
            return {"ok": False, "error": "BP advisor is disabled"}
        bp_payload = req.get("bp")
        if not isinstance(bp_payload, dict):
            return {"ok": False, "error": "missing 'bp' object"}
        bp_rule = bp_payload.get("rule_mode")
        if bp_rule in ("sports", "wild"):
            engine.set_rule_mode(bp_rule)
        bp_adv = bp_advisor.advise(bp_payload)
        return {"ok": True, "bp_advice": bp_adv}

    if cmd == "advise":
        battle = req.get("battle")
        if not isinstance(battle, dict):
            return {"ok": False, "error": "missing 'battle' object"}
        top_k = max(1, min(13, int(req.get("top_k") or 4)))
        rule_mode = req.get("rule_mode")
        bp_opp_pool = req.get("bp_opp_pool")
        override_search: SearchConfig | None = None
        if req.get("search") is not None:
            override_search = SearchConfig.from_preset(
                str(req["search"]),
                num_worlds=int(req["num_worlds"]) if req.get("num_worlds") is not None else None,
                time_budget_ms=float(req["time_budget_ms"]) if req.get("time_budget_ms") is not None else None,
            )
        adv = engine.advise_snapshot(
            battle,
            top_k=top_k,
            rule_mode=rule_mode,
            search_config=override_search,
            bp_opp_pool=bp_opp_pool,
        )
        recs = adv.get("recommendations") or []
        return {
            "ok": True,
            "advice": adv,
            "top1": recs[0] if recs else None,
        }

    return {"ok": False, "error": f"unknown cmd: {cmd!r}"}


class _NDJSONHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        server: AdvisorTcpServer = self.server  # type: ignore[assignment]
        for raw_line in self.rfile:
            text = raw_line.decode("utf-8", "replace").strip()
            if not text:
                continue
            try:
                req = json.loads(text)
                if not isinstance(req, dict):
                    resp = {"ok": False, "error": "request must be a JSON object"}
                else:
                    resp = handle_advisor_request(req, server.engine, server.bp_advisor)
            except Exception as exc:
                resp = {"ok": False, "error": str(exc)}
            payload = (json.dumps(resp, ensure_ascii=False) + "\n").encode("utf-8")
            self.wfile.write(payload)
            self.wfile.flush()


class AdvisorTcpServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        engine: LiveAdvisorEngine,
        bp_advisor: LiveBPAdvisor | None = None,
    ):
        self.engine = engine
        self.bp_advisor = bp_advisor
        super().__init__(server_address, _NDJSONHandler)


def main() -> None:
    p = argparse.ArgumentParser(description="Seer AI Localhost NDJSON Inference & Online-Search Server")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=17789)
    p.add_argument("--ckpt", default=str(DEFAULT_CKPT))
    p.add_argument("--wild-ckpt", default=str(DEFAULT_WILD_CKPT) if DEFAULT_WILD_CKPT else "")
    p.add_argument("--side", default="player", choices=["player", "enemy"])
    p.add_argument("--obs-mode", default="live", choices=["live", "full"])
    p.add_argument("--rule-mode", default="sports", choices=["sports", "wild"])
    p.add_argument(
        "--search",
        default="mcts_parallel",
        choices=["off", "1ply_wide", "mcts_fast", "mcts", "mcts_deep", "mcts_parallel", "1ply", "1ply_w4", "2ply_fast", "2ply", "2ply_wide"],
    )
    p.add_argument("--search-worlds", type=int, default=0)
    p.add_argument("--search-budget-ms", type=float, default=0.0)
    p.add_argument("--bp-net", default="", help="Optional path to custom BP-Net checkpoint")
    p.add_argument("--lead-mode", default="1ply", choices=["turn0", "1ply", "1ply_mcts"])
    p.add_argument(
        "--verify-pick-teams",
        dest="verify_pick_teams",
        action="store_true",
        default=True,
        help="Enable Battle-Model full-6v6 Pick-6 verification (default: on)",
    )
    p.add_argument(
        "--no-verify-pick-teams",
        dest="verify_pick_teams",
        action="store_false",
        help="Disable Battle-Model full-6v6 Pick-6 verification",
    )
    p.add_argument("--no-bp", action="store_true")
    args = p.parse_args()

    search_cfg = SearchConfig.from_preset(
        args.search,
        num_worlds=(args.search_worlds if args.search_worlds > 0 else None),
        time_budget_ms=(args.search_budget_ms if args.search_budget_ms > 0 else None),
    )
    engine = LiveAdvisorEngine(
        args.ckpt,
        side=args.side,
        obs_mode=args.obs_mode,
        wild_ckpt_path=(args.wild_ckpt or None),
        rule_mode=args.rule_mode,
        search_config=search_cfg,
    )
    bp_advisor = None if args.no_bp else LiveBPAdvisor(
        rule_mode=args.rule_mode,
        bp_net_path=(args.bp_net or None),
        battle_engine=engine,
        lead_mode=args.lead_mode,
        verify_pick_teams=bool(args.verify_pick_teams),
    )
    server = AdvisorTcpServer((args.host, args.port), engine, bp_advisor=bp_advisor)
    summary = engine.model_summary()
    print(
        f"[Seer AI RPC] listening on {args.host}:{args.port} | "
        f"ckpt={Path(args.ckpt).parent.name}/{Path(args.ckpt).name} | "
        f"device={summary.get('device')}{'/bf16' if summary.get('bf16') else ''} | "
        f"search={search_cfg.resolved_preset}(W={search_cfg.num_worlds},P={summary.get('parallel_workers', 1) or 1}) | bp={'ON' if bp_advisor else 'OFF'}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        engine.close()


if __name__ == "__main__":
    main()
