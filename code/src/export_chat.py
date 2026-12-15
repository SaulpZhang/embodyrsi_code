"""Readable historical Pi conversations. Does not reconstruct HTTP requests."""
import base64
import hashlib
import json
import sys
import re
from pathlib import Path


def export(session):
    role = session.parent.parent
    episode = role.parent
    images = {hashlib.sha256(p.read_bytes()).digest(): "../"+p.name for p in episode.glob("*.png")}
    messages, summaries = [], []
    for line in session.open():
        if not line.endswith("\n"):
            break  # the running session may still be writing its last record
        event = json.loads(line)
        if event["type"] == "compaction":
            summaries.append(dict(after_messages=len(messages), summary=event.get("summary")))
        if event["type"] != "message":
            continue
        msg = event["message"]
        sender = msg["role"]
        if sender not in ("user", "assistant", "toolResult"):
            continue
        out = {"role": "tool" if sender == "toolResult" else sender}
        if sender == "toolResult":
            out["tool_call_id"] = msg["toolCallId"]
        parts = []
        frame = None
        content = msg["content"]
        if isinstance(content, str):
            content = [{"type":"text","text":content}]
        for part in content:
            kind = part["type"]
            if kind == "text":
                parts.append({"type":"text", "text":part["text"]})
                try:
                    text = part["text"]
                    # Preserve the original message, including a possible goal prefix.
                    boundary = text.rfind("\n\n{") if sender == "user" else -1
                    obj = json.loads(text if boundary < 0 else text[boundary+2:])
                    if isinstance(obj, dict) and isinstance(obj.get("frame"), str):
                        frame = obj["frame"]
                except ValueError:
                    pass
            elif kind == "image":
                data = base64.b64decode(part["data"])
                # Identical observations can belong to different time steps.
                if frame and re.fullmatch(r"[0-9]+\.png", frame):
                    path = episode / frame
                    if path.is_file() and path.read_bytes() == data:
                        parts.append({"type":"image_url","image_url":{"url":"../"+frame}})
                        continue
                digest = hashlib.sha256(data).digest()
                if digest not in images:
                    dest = role / ("image-"+digest.hex()+"."+{"image/png":"png","image/jpeg":"jpeg","image/webp":"webp","image/gif":"gif"}[part["mimeType"]])
                    if dest.suffix not in (".png",".jpeg",".webp",".gif"):
                        raise ValueError("Unknown image format")
                    dest.write_bytes(data)
                    images[digest] = dest.name
                parts.append({"type":"image_url","image_url":{"url":images[digest]}})
            elif kind == "thinking":
                out["reasoning_content"] = out.get("reasoning_content","")+part["thinking"]
            elif kind == "toolCall":
                out.setdefault("tool_calls",[]).append({"id":part["id"],"type":"function",
                    "function":{"name":part["name"],"arguments":json.dumps(part["arguments"],ensure_ascii=False)}})
        out["content"] = parts[0]["text"] if len(parts)==1 and parts[0]["type"]=="text" else parts or None
        messages.append(out)
    template = episode.parent.parent / "trajectory-template.json"
    if template.exists() and role.name == "TASK" and episode.parent.name == "fixed":
        path = role / "trajectory.json"
        if (role / "completions").exists():
            return  # never overwrite a natively recorded transcript
        if len(list(session.parent.glob("*.jsonl"))) != 1:
            raise ValueError("Expected one Pi session per task")
        doc = json.loads(template.read_text())
        assert list(doc) == ["tools", "messages"] and len(doc["messages"]) == 1
        assert doc["messages"][0]["role"] == "system"
        doc["messages"].extend(messages)
    else:
        path = role / ("chat-"+session.stem+".json")
        doc = dict(source="pi_session_reconstructed",messages=messages,compactions=summaries)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc,ensure_ascii=False,indent=2)+"\n")
    tmp.replace(path)
    print(episode.name,role.name,len(messages))


if __name__ == "__main__":
    for file in Path(sys.argv[1]).glob("run-*/[TC]*/sessions/*.jsonl"):
        export(file)
