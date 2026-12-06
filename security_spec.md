# Security Specification & Payload-First TDD (Phase 0)

## 1. Data & Access Invariants
1. **Identity & Role Integrity:** A user creating `/users/{userId}` can ONLY create their own profile (`userId == request.auth.uid`) with `role == 'student'` or `'international_student'` and `accountStatus == 'active'`, unless verified as the bootstrap admin email (`educationrevolution90@gmail.com`). Users can never self-promote to `admin` or `teacher`.
2. **PII Isolation:** Personal emails, phone numbers, and guardian addresses live in `/users/{userId}/private/{docId}` and are strictly readable only by `isOwner(userId)` or `isAdmin()`.
3. **Immutable Audit & Ownership Fields:** `uid`, `createdAt`, and `authorUid` cannot be overwritten on updates; `createdAt` and `updatedAt` must match `request.time`.
4. **No Blanket Reads or Client-Trusted Queries:** `allow list` rules explicitly validate `resource.data` against `request.auth.uid` or verified admin email (`isAdminEmail()`), never relying on client-supplied `where()` filters.
5. **Financial & Access Entitlement Lock:** Only verified admins can mutate `/featureConfig`, `/accessGrants`, `/pricingPlans`, or `/feeRecords`.

## 2. "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Self-Promotion:** Student creates `/users/{uid}` with `role: "admin"` -> Denied.
2. **Shadow Field Injection:** Student creates `/users/{uid}` with extra field `isVerified: true` -> Denied (`hasOnly` guard).
3. **Role Escalation on Update:** Student updates own `/users/{uid}` changing `role` to `"teacher"` -> Denied (`affectedKeys().hasOnly(['displayName', 'timezone', 'curriculum', 'updatedAt'])`).
4. **Cross-User PII Read:** Authenticated student reads `/users/{otherUid}/private/info` -> Denied.
5. **Unverified Email Spoofing:** User with `email: "educationrevolution90@gmail.com"` and `email_verified: false` attempts admin write -> Denied.
6. **ID Poisoning:** Client writes document with 300-character ID or invalid characters `../admin` -> Denied (`isValidId`).
7. **Timestamp Forgery:** Client writes `createdAt` backdated to `2020-01-01` instead of `request.time` -> Denied.
8. **Teacher Impersonation:** Student writes to `/teachers/{uid}` -> Denied.
9. **Unauthorized Fee Mutation:** Student updates `/feeRecords/{id}` setting `status: "Paid"` -> Denied.
10. **Unauthorized Access Grant:** Student creates `/accessGrants/{id}` granting self paid course -> Denied.
11. **Public Enquiry Scraping:** Student calls `list` or `get` on `/publicEnquiries` -> Denied.
12. **Audit Log Tampering:** Any user attempts `update` or `delete` on `/auditLogs/{id}` -> Denied.
