"""Inert fixture for the stock baseline checkpoint. No real stock graph."""
import json,os,sys
from pathlib import Path
assert sys.argv[1:]==["--once","--bound-stdin","--private-hd-graph"]
row=json.loads(sys.stdin.readline())
assert set(row)=={"schema","owner","path","claim"} and row["claim"] is None
assert sys.stdin.read()==""
if Path(os.environ["AIRPODS_HD_TEST_GRAPH"]).read_text()=="yes":
    print("hd-exact-graph",flush=True)
else:sys.exit(2)
