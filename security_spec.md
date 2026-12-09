# Security Specification & Payload-First TDD (Phase 0)

## 1. Data & Access Invariants
1. **Identity, Super-Admin & Branch Integrity:** A user creating `/users/{userId}` can ONLY create their own profile (`userId == request.auth.uid`) with `role == 'student'` or `'international_student'`, `accountStatus == 'active'`, and `enrollmentStatus == 'pending_review'`, unless provisioned by an authenticated admin with branch scope. Users can never self-promote to `admin`, `branch_manager`, or `teacher`. Admin authorization is verified strictly via `/admins/{request.auth.uid}` (`active == true`), and baseline catalog synchronization requires `isSuperAdmin()` (`branchScope == 'all' && role == 'super_admin'`), never just a Google email claim.
2. **PII Isolation & Branch-Wise Scope:** Personal emails, phone numbers, and guardian addresses live in `/users/{userId}/private/{docId}` and are strictly readable only by `isOwner(userId)`, `isSuperAdmin()`, or a branch admin matching `hasBranchAccess(branchId)`.
3. **Immutable Audit & Ownership Fields:** `uid`, `createdAt`, `updatedAt == request.time`, and `authorUid` cannot be forged or overwritten on updates.
4. **No Public Writes, Blanket Reads, or Client-Trusted Queries:** Zero public write access (`/publicEnquiries` accepts authenticated admin writes only; public enquiries enter via rate-limited backend API `/api/public/enquiries`). `allow list` rules explicitly validate `resource.data` against `request.auth.uid`, `isSuperAdmin()`, or `adminData().branchScope`.
5. **Financial, Admin & Teacher Isolation:** Only verified super-admins can mutate `/featureConfig`, `/pricingPlans`, `/accessGrants`, `/branches`, or `/campaigns`. Teachers are strictly blocked from financial/admin collections (`/students`, `/feeRecords`, `/payments`, `/pricingPlans`, `/accessGrants`, `/admins`, `/campaigns`, `/notifications`, `/admissionApplications`, `/auditLogs` reads). Students can access only their own authorized records.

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
