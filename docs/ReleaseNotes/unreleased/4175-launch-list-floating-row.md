## Launch list — the floating-rate row is removed

Floating-rate loans were retired on 2026-12-02, so the launch list no longer carries a row for them. The row could never be read on any network (its switch was to ship with a floating core that will not be built), so it only ever reported "unknown". The launch check now compares three rows: the platform token and its transport, the backstop, and the rate reference.

The rate reference row is unchanged. It stays not installed on main networks until a network has real outside sources, and it is installed then by a delayed change through the governance timelock.

Closes #4175.
