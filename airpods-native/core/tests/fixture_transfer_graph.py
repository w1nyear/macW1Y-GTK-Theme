"""Synthetic graph entry point; never connects to a running audio service."""
import json,os,runpy,sys
from pathlib import Path
if sys.argv[1:]==["--once","--bound-stdin","--local-idle-view"]:
    b=json.loads(sys.stdin.readline())
    assert b["schema"]==1 and b["path"]=="/org/bluez/hci900/dev_02_00_00_00_00_42"
    kind=Path(os.environ["HANDOFF_TRANSFER_CAPTURE"]).read_text().strip()
    busy=kind=="capture"
    print(json.dumps(dict(schema=3,attachment="connected",local_playback="none",local_capture="same-pair" if busy else "none",
          local_communication="unknown",iphone_state="unknown",local_idle_view="visible-busy" if busy else "quiet-view"),separators=(",",":")))
else:
    runpy.run_path(str(Path(__file__).with_name("fixture_provider_graph.py")),run_name="__main__")
