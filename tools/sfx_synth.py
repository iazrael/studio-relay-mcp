# Compatibility entry point for existing CLI and module users.
if __package__:
    from ._media_entry import load
else:
    from _media_entry import load

load(__name__, __file__)
