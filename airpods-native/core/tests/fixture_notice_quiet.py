#!/usr/bin/python3
import json,os,sys,time
from pathlib import Path
assert sys.argv[1:]==["--once","--bound-stdin","--local-idle-view"]
b=json.loads(sys.stdin.readline())
assert b==dict(schema=1,owner=b["owner"],path="/org/bluez/hci900/dev_02_00_00_00_00_42") and b["owner"].startswith(":")
v=Path(os.environ["NOTICE_MOCK_GRAPH"]).read_text().strip()
if v=="late":time.sleep(2)
busy=(v=="capture")
print(json.dumps(dict(schema=3,attachment="connected",local_playback="none",local_capture="same-pair" if busy else "none",local_communication="unknown",iphone_state="unknown",local_idle_view="visible-busy" if busy else ("unknown" if v=="unknown" else "quiet-view")),separators=(",",":")))
