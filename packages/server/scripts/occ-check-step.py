"""Reload a STEP file with OpenCascade and check every solid.

Usage: python occ-check-step.py file.step
Prints one JSON object: {"solids": n, "invalid": [...], "shells": n}.
Needs the `cadquery-ocp` package (import OCP).
"""
import json
import sys

from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_SHELL, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer

reader = STEPControl_Reader()
if reader.ReadFile(sys.argv[1]) != IFSelect_RetDone:
    print(json.dumps({"error": "read failed"}))
    sys.exit(2)
reader.TransferRoots()
shape = reader.OneShape()

solids = 0
invalid = []
exp = TopExp_Explorer(shape, TopAbs_SOLID)
while exp.More():
    solid = exp.Current()
    if not BRepCheck_Analyzer(solid).IsValid():
        invalid.append(solids)
    solids += 1
    exp.Next()

# Free shells (surface models) are not inside a solid.
free_shells = 0
exp = TopExp_Explorer(shape, TopAbs_SHELL, TopAbs_SOLID)
while exp.More():
    free_shells += 1
    exp.Next()

print(json.dumps({"solids": solids, "invalid": invalid, "freeShells": free_shells}))
