## Analytics figures wait until the indexer has read the older records

While the indexer is still reading a network's older claim and recycling
records, the loop-closure and recycling feeds now say so instead of giving
part-recorded days and totals, including zero totals for a network with no
recycling rows yet. The recycling section of the analytics page shows its
totals as "not yet recorded" until then. The backing reading is unaffected.
