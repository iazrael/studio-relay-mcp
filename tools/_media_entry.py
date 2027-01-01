"""Dispatch historical media entry points without duplicating tool implementations."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys


def load(name, old_file):
    path = Path(old_file).resolve()
    target = path.parents[1] / "packages" / "mcp" / "tools" / path.name
    sys.path.insert(0, str(target.parent))
    spec = spec_from_file_location(name, target)
    module = module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
