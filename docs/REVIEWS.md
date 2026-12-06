# Review log

## Round 1 — product and architecture

Read-only review agent examined the initial plan and found six concrete gaps.
Integrated: automatic microservices removed because headcount does not establish independent ownership; exact heuristic thresholds and capability table; production full-stack serving on one origin; PostgreSQL bootstrap and per-service ownership; defined zero-safe slider mapping; q remains printable in name entry.
No user decisions were required. The first round changed architecture and contracts, so the plan is not yet at steady state.

External documents were checked by the implementing agent. The review agent did not claim independent external verification.

## Round 2 — correctness and file safety

Integrated phase-aware hosting/topology/storage resolution; immutable generator technology identity; complete capability validation; generator and template-pack digests with self-hash exclusion; pre-parse byte limits and merged file/directory conflict validation.
Replaced the self-imposed atomic-visibility claim with an exclusive directory transaction, tracking owned files and empty-only cleanup. This avoids a platform-specific native dependency or hidden backing directory. A crash may leave an incomplete target and must be documented honestly.
The skill's bead conversion uses explicit dependency edges. No review is recorded as a passed runtime test.

## Round 3 — starter behavior and evidence

Required database URLs for PostgreSQL recipes in production, preserving the transparent local SQLite development mode. Defined verification results per phase and separated unavailable PostgreSQL/native/browser runtime evidence. Added browser CRUD/reload acceptance and app-specific distribution rationale rules.
These refinements preserve the architecture. Mobile hydration and write ordering, CLI concurrency/corrupt-file handling, real boundary tests and coverage requirements are now explicit in CONTRACTS.md.

## Round 4 — fresh-context contract review

A fresh read-only agent checked the entire document set and confirmed the documented DAG is acyclic. Integrated three bounded corrections: client-only immutable topology mappings, valid complete manifest required for completion evidence, and exact recipe matching for template packs. Added merged-overlay conflict/digest acceptance. No architecture redesign remains.
The reviewer did not claim to inspect populated beads or run frameworks. Actual graph and runtime checks follow separately.

## Implementation review

The fresh-context reviewer then inspected the implementation read-only. Fixed: mutable prepared names were revalidated before output; the file map is snapshotted and manifest hashes recomputed; malformed source URLs remain input errors; JSON generation requires noninteractive mode; client hosting explanations retain their catalog rules; quality arrows return to their original integer; arbitrary valid team sizes move toward the next larger/smaller detent.

Native File.move overwrite was checked against the installed Expo implementation and replaced with uniquely named, recoverable snapshots. Generic request errors no longer expose database details. Service factories were separated from listening entrypoints, allowing real routes and separate SQLite persistence to be tested without a TCP listener. The import boundary gate uses the TypeScript parser and its rejection behavior was exercised with real prohibited imports.

The nine-recipe matrix caught generated lint and Expo resolution defects, which were fixed before a full successful rerun. Root contract/subprocess/keyboard tests, package installation outside the workspace, and actual custom-catalog/source-pack execution provide separate evidence. PostgreSQL, browser TCP flows and native-device runtime are explicitly unverified in VALIDATION.md.
