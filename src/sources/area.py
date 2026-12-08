"""
The search area (2026-12-01): one list of zip codes for every script that
cannot simply ask the inventory which zips it holds.

ZIPS: the inventory, nearest the reference point first. The first three
were added Aug-Oct 2026; the next five on 2026-12-01 (RentCast property
data pulled the night before, in the last hours of a billing period).

CHEVERLY_ZIPS: only for the Town of Cheverly's own newsletter imports
(police log, town news). Their street vocabulary decides which newsletter
passages go to the local model, so it deliberately stays the zips around
the town rather than growing with the search area.
"""
ZIPS = ("20785", "20710", "20784", "20781", "20722", "20737", "20712", "20782")
CHEVERLY_ZIPS = ("20781", "20784", "20785")
