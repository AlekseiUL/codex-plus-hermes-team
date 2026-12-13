"""Bounded text-only consultation via the documented Hermes AIAgent Python library."""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import sys


def resolve_runtime_root(explicit=None):
    """Use operator-owned source paths, including after native PM re-exec.

    PM re-enters this script with its store Python, whose prefix is not a checkout.
    Never infer source from cwd, PYTHONPATH, or an editable build-time snapshot.
    """
    if explicit is not None:
        if not Path(explicit).is_absolute():
            raise RuntimeError("ADVICE_SDK_SOURCE_UNAVAILABLE")
        candidates = [Path(explicit)]
    else:
        candidates = [Path(sys.prefix).parent, Path.home() / ".hermes/runtime/current"]
    for candidate in candidates:
        try:
            root = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if all((root / name).is_file() for name in (
                "run_agent.py", "hermes_bootstrap.py", "hermes_cli/__init__.py", "pyproject.toml")):
            return root
    raise RuntimeError("ADVICE_SDK_SOURCE_UNAVAILABLE")


def assert_zero_tools(agent):
    if (agent.enabled_toolsets != [] or agent.tools != []
            or agent.valid_tool_names != set()):
        raise RuntimeError("ADVICE_ZERO_TOOLS_REFUSED")


def create_agent(runtime, model, *, seconds=280, config=None):
    from run_agent import AIAgent
    from hermes_constants import get_hermes_home, resolve_reasoning_config
    if config is None:
        from hermes_cli.config import load_config_readonly
        config = load_config_readonly()
    agent = AIAgent(
        model=model, provider=runtime.get("provider"), requested_provider=runtime.get("requested_provider"),
        base_url=runtime.get("base_url"), api_key=runtime.get("api_key"), api_mode=runtime.get("api_mode"),
        credential_pool=runtime.get("credential_pool"), acp_command=runtime.get("command"), acp_args=runtime.get("args"),
        enabled_toolsets=[], max_iterations=1, run_budget_seconds=seconds,
        quiet_mode=True, save_trajectories=False, skip_background_review=True,
        load_soul_identity=True, platform="cli", cwd=str(Path.cwd()), session_db=None,
        reasoning_config=resolve_reasoning_config(config, model),
        service_tier=(config.get("agent") or {}).get("service_tier") or None,
        request_overrides={"tool_choice": "none"},
    )
    if getattr(agent, "hermes_home", None):
        if Path(agent.hermes_home).resolve() != get_hermes_home().resolve():
            raise RuntimeError("ADVICE_PROFILE_SCOPE_REFUSED")
    try:
        assert_zero_tools(agent)
    except Exception:
        agent.close()
        raise
    return agent


def consult(agent, prompt):
    # No tools are removed/renamed and no native method is patched. Fail closed on drift.
    assert_zero_tools(agent)
    result = agent.run_conversation(user_message=prompt, conversation_history=[])
    assert_zero_tools(agent)
    text = result.get("final_response") if isinstance(result, dict) else None
    if (not isinstance(text, str) or not text.strip() or result.get("error")
            or result.get("failed") or result.get("partial") or result.get("interrupted")
            or result.get("completed") is False):
        raise RuntimeError("ADVICE_NO_VERIFIED_RESPONSE")
    return text.strip()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--seconds", type=int, default=280)
    parser.add_argument("--runtime-root", help="Trusted Hermes source root selected by bridge configuration")
    args = parser.parse_args(argv)
    if not 1 <= args.seconds <= 580 or not args.prompt.strip():
        raise RuntimeError("ADVICE_INVALID_REQUEST")
    if any(key.startswith("HERMES_KANBAN_") for key in os.environ):
        raise RuntimeError("ADVICE_WORKER_CONTEXT_REFUSED")
    runtime_root = resolve_runtime_root(args.runtime_root)
    sys.path.insert(0, str(runtime_root))
    from hermes_cli.profiles import resolve_profile_env
    os.environ["HERMES_HOME"] = resolve_profile_env(args.profile)
    from hermes_constants import get_hermes_home, profile_name_for_home
    if profile_name_for_home(get_hermes_home()) != args.profile:
        raise RuntimeError("ADVICE_PROFILE_SCOPE_REFUSED")
    # Let native PM select/re-exec its interpreter before loading provider dependencies.
    # The configured source survives that re-exec independently of sys.prefix.
    import hermes_bootstrap  # noqa: F401
    from hermes_cli.env_loader import load_hermes_dotenv
    load_hermes_dotenv(hermes_home=get_hermes_home())
    from hermes_cli.config import load_config_readonly, require_parseable_user_config
    require_parseable_user_config()
    from hermes_cli.runtime_provider import resolve_runtime_with_fallback
    config = load_config_readonly()
    raw = config.get("model") or {}
    settings = raw if isinstance(raw, dict) else {"default": raw}
    model = settings.get("default") or settings.get("model") or ""
    runtime, fallback = resolve_runtime_with_fallback(config, requested=settings.get("provider"),
                  target_model=model, explicit_base_url=settings.get("base_url"))
    if fallback:
        model = fallback["model"]
    agent = create_agent(runtime, model, seconds=args.seconds, config=config)
    try:
        return consult(agent, args.prompt)
    finally:
        agent.close()


if __name__ == "__main__":
    try:
        # Keep native startup prose/debug output out of the MCP result; never print credentials.
        with contextlib.redirect_stdout(io.StringIO()):
            text = main()
        print(json.dumps({"text": text, "zeroToolsVerified": True}, ensure_ascii=False))
    except Exception:
        print(json.dumps({"error": "ADVICE_SDK_FAILED", "zeroToolsVerified": False}), file=sys.stderr)
        raise SystemExit(1)
