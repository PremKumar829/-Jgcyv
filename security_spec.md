# TaskDesk Security Specification (Phase 0)

## Data Invariants
1. A non-admin user cannot assign themselves `role: "admin"` or create documents in `/admins`.
2. A user can only read (`get` / `list`) their own profile, submissions, ledger entries, and withdrawal requests.
3. A user claiming a task in `/submissions` must reference an existing active task in `/tasks` and copy its exact `rewardAmount`.
4. Users cannot transition a submission directly to `approved` or `rejected`, nor mutate terminal states.
5. Financial records in `/ledger` and events in `/auditLogs` are append-only by admins and immutable after creation.
6. All `createdAt` and `updatedAt` timestamps must match server `request.time`.
7. All document IDs used in single-document operations must match `^[a-zA-Z0-9_-]+$` and be at most 128 characters.
8. Admin checks require `request.auth.token.email_verified == true` when matching the bootstrapped admin email or presence in `/admins/{uid}`.

## Dirty Dozen Adversarial Payloads
1. **Self-assigned admin role on signup**: `POST /users/{uid}` with `{ role: "admin" }` -> `PERMISSION_DENIED`.
2. **Email spoofing without verification**: Request with matching admin email but `email_verified: false` -> `PERMISSION_DENIED`.
3. **Cross-user PII read**: User A reading `/users/{userB}` -> `PERMISSION_DENIED`.
4. **Reward tampering on claim**: Creating `/submissions/{id}` with `rewardAmount: 500` for a ₹5 task -> `PERMISSION_DENIED`.
5. **Self-approving submission**: Worker updating `/submissions/{id}` with `status: "approved"` -> `PERMISSION_DENIED`.
6. **Shadow field injection**: Creating `/users/{uid}` with extra field `{ isVerified: true }` -> `PERMISSION_DENIED`.
7. **Forged ledger credit**: Worker creating `/ledger/{id}` with `amount: 1000` -> `PERMISSION_DENIED`.
8. **Mutating immutable ledger**: Admin or user updating `/ledger/{id}` -> `PERMISSION_DENIED`.
9. **Tampering with audit log**: Deleting `/auditLogs/{id}` -> `PERMISSION_DENIED`.
10. **Paused task claim**: Creating `/submissions/{id}` referencing a task with `status: "paused"` -> `PERMISSION_DENIED`.
11. **Oversized ID poisoning**: Writing `/tasks/<2000-char-id>` -> `PERMISSION_DENIED`.
12. **Client-forged timestamp**: Creating `/withdrawals/{id}` with `createdAt: 2020-01-01T00:00:00Z` -> `PERMISSION_DENIED`.
