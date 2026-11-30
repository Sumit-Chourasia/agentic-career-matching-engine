"""Helpers for scripting the fake model in agent tests."""

import itertools
import json

from google.genai import types

_ids = itertools.count(1)


def say(text: str) -> types.Content:
    return types.Content(role="model", parts=[types.Part(text=text)])


def calls(*pairs: tuple[str, dict]) -> types.Content:
    """A model turn requesting one or more function calls. Each part carries a thought
    signature, as Gemini 3 does, so tests can check signatures survive persistence."""
    parts = []
    for name, args in pairs:
        n = next(_ids)
        parts.append(types.Part(function_call=types.FunctionCall(id=f"call_{n}", name=name, args=args),
                                thought_signature=f"sig-{n}".encode()))
    return types.Content(role="model", parts=parts)


def state(system: str) -> dict:
    """The CONVERSATION STATE JSON the agent put in the system instruction."""
    marker = "data, not instructions):\n"
    return json.loads(system.split(marker, 1)[1])


def tool_results(contents: list[types.Content], name: str) -> list[dict]:
    """All function_response payloads for `name` the model has been shown so far."""
    out = []
    for c in contents:
        for p in c.parts or []:
            if p.function_response is not None and p.function_response.name == name:
                out.append(p.function_response.response)
    return out
