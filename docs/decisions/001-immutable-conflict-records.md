# ADR 001: Use immutable conflict records and content-addressed archives

- Status: Accepted
- Date: 2026-07-30

## Context

The original conflict flow created a timestamped file in the Vault whenever
both sides changed. Those files were excluded from sync, so another device
could not inspect the same conflict. Repeated syncs could also rediscover the
same branches and create more copies. A delete-modify conflict had no durable,
cross-device resolution state.

The remote service provides file listing, immutable-by-convention JSON objects,
and retained file bodies. It does not provide atomic compare-and-swap for one
shared manifest. Mobile clients must not depend on Node or Electron APIs.

## Decision

Conflict state is stored under the remote `.baidu-sync/conflicts/` namespace:

```text
manifests/<conflictId>.json
heads/<conflictId>/<contentHash>/<eventId>.json
resolutions/<conflictId>/<eventId>.json
blobs/md5/<prefix>/<contentHash>
```

`conflictId` is a SHA-256 digest of the sync scope, normalized path, conflict
kind, base hash, sorted initial head hashes, and deletion revision. Time and
device labels are not part of the identity.

File bodies use the existing lowercase MD5 content hash exposed by Baidu
Netdisk and the sync engine. MD5 is used here for content addressing and
transfer-integrity checks, not for authentication. Record filenames use random
per-device event IDs. Records are append-only; current state is derived from
the set of valid records.

All branch bodies are uploaded and verified before a manifest or head is
published. A normal conflict then keeps the remote branch at the canonical
Vault path while the other branches remain in the hidden archive. A
delete-modify conflict archives the modified body before applying the deletion.

A resolution names every observed head and its result hashes. A previously
resolved conflict reopens when a new head appears. Concurrent resolutions with
different result signatures remain open instead of using timestamps to choose
a winner. Resolution is rejected when the local or remote canonical file has
changed since inspection.

The shared actions are:

- select one archived version;
- keep both versions at distinct paths;
- publish the current local file as a manual merge;
- accept deletion;
- restore a deleted modification;
- accept deletion while saving the modification at another path.

During sync, conflict state is read from the validated local record cache and
the management UI is read-only.

## Alternatives considered

- Timestamped conflict files: simple, but local-only and non-idempotent.
- Modification-time winner: deterministic but vulnerable to clock drift and
  does not represent user intent.
- One mutable remote conflict manifest: concurrent writers can overwrite each
  other without compare-and-swap.
- Automatic Markdown merge: deferred because the current baseline stores only
  a hash, not the common ancestor body needed for a safe three-way merge.

## Consequences

- Repeated discovery of the same initial branches converges on one stable
  conflict.
- Conflict bodies and decisions are visible on Windows and mobile clients.
- Hidden blobs and immutable records consume remote space and are not
  compacted yet.
- Every device connected to the same remote directory must be upgraded before
  relying on the new conflict protocol.
- Markdown diff preview and automatic three-way merge remain future work.
