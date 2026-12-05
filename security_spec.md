# Security Specification (Payload-First TDD)

## 1. Data Invariants
1. Every document across `users`, `protectedAddresses`, `deliveryEvents`, `consentDecisions`, `incidents`, `agentExecutionLogs`, and `usageMetrics` belongs strictly to one authenticated, email-verified user (`uid` / `ownerUid == request.auth.uid`).
2. Self-registration in `users/{userId}` can only set `role == 'owner'`, preventing privilege escalation, and `uid`, `email`, `role`, and `createdAt` are immutable after creation.
3. No delivery event can bypass `ownerUid` matching, contain unbounded arrays, or hold invalid status/risk/platform enums.
4. Once a `deliveryEvents` document reaches a terminal status (`Approved`, `Rejected`, `Sender Blocked`, `Auto-Cancelled`, `Verified`), subsequent client updates are rejected (terminal state locking).
5. Audit collections (`consentDecisions`, `incidents`, `agentExecutionLogs`, `usageMetrics`) are append-only (`allow update, delete: if false;`) and require `createdAt == request.time`.
6. Document IDs across all collections match `^[a-zA-Z0-9_\-]+$` (`1..128` chars) to block path/ID poisoning.

## 2. Dirty Dozen Adversarial Payloads
1. **Unauthenticated read/write**: `request.auth == null` reading `/users/alice` -> `PERMISSION_DENIED`.
2. **Unverified email write**: `request.auth.token.email_verified == false` creating `/protectedAddresses/addr1` -> `PERMISSION_DENIED`.
3. **Cross-user PII read**: `uid = 'bob'` reading `/users/alice` or `/protectedAddresses/alice_home` -> `PERMISSION_DENIED`.
4. **Cross-user list scraping**: `uid = 'bob'` running `list` on `/deliveryEvents` without `where('ownerUid', '==', 'bob')` -> `PERMISSION_DENIED`.
5. **Identity spoofing on create**: `uid = 'bob'` creating `/deliveryEvents/ev1` with `ownerUid: 'alice'` -> `PERMISSION_DENIED`.
6. **Privilege escalation on user create**: `uid = 'bob'` creating `/users/bob` with `role: 'admin'` -> `PERMISSION_DENIED`.
7. **Shadow ghost field injection**: Creating `/deliveryEvents/ev1` with an extra field `isBypassed: true` -> `PERMISSION_DENIED`.
8. **ID poisoning**: Writing `/incidents/..%2Fadmin..` or 200-char ID -> `PERMISSION_DENIED`.
9. **Oversized string DoW**: Writing `riskReason` of length 2000 (> 280 maxLength) -> `PERMISSION_DENIED`.
10. **Array flooding**: Creating `/protectedAddresses/addr1` with 50 `trustedSenders` (> 30 max) -> `PERMISSION_DENIED`.
11. **Terminal state mutation**: Updating `/deliveryEvents/ev1` after `status == 'Rejected'` -> `PERMISSION_DENIED`.
12. **Audit log tampering**: Updating or deleting `/agentExecutionLogs/log1` or `/consentDecisions/dec1` -> `PERMISSION_DENIED`.
