# Security Specification — SDN Duri Kosambi 04 Pagi Firestore Rules

## 1. Data Invariants
1. **Default Deny**: Any unmatched path under `/databases/{database}/documents` MUST be rejected (`allow read, write: if false`).
2. **Email Verification**: Every authenticated read/write relying on email identity (`isBootstrappedAdmin`, `school_staff_emails`) MUST verify `request.auth.token.email_verified == true`.
3. **School Scope & ID Hardening**: All document IDs (`docId`) MUST match `^[a-zA-Z0-9_-]+$` (`<= 128` chars) — or for `school_staff_emails`, `^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$` (`<= 128` chars) — and every record MUST declare `schoolId == 'sddk04'`.
4. **PII Isolation**: User records in `/users/{docId}` (containing `email`, `nip`, `passwordHash`) may ONLY be read by the owning user (`resource.data.uid == request.auth.uid`) or a verified school administrator (`isSchoolAdmin()`), and may ONLY be created/updated/deleted by `isSchoolAdmin()`.
5. **Private Draft Isolation**: `/private_draft_folders/{docId}` and `/private_draft_files/{docId}` may ONLY be read or written by the `ownerUid` or `isSchoolAdmin()`.
6. **Temporal Integrity & Immutability**: `createdAt == request.time` on creation, `createdAt == existing().createdAt` on update, and `updatedAt == request.time` on every write.
7. **Strict Key Allowlists**: Every document creation enforces `keys().hasAll(...) && keys().hasOnly(...)`, and every update enforces `affectedKeys().hasOnly(...)` to block shadow/ghost field injection.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Read**: `GET /students/1` with `auth = null` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: `GET /students/1` with `email = 'promptfarel@gmail.com'`, `email_verified = false` -> `PERMISSION_DENIED`.
3. **Non-Staff Outsider Read**: `LIST /students` with verified `email = 'stranger@gmail.com'` not in `school_staff_auth` or `school_staff_emails` -> `PERMISSION_DENIED`.
4. **PII Blanket Read**: Non-admin staff attempting `GET /users/2` belonging to another UID -> `PERMISSION_DENIED`.
5. **Self-Privilege Escalation**: Non-admin user creating/updating `/school_staff_auth/{uid}` with `roleCode: 'admin'` -> `PERMISSION_DENIED`.
6. **Shadow / Ghost Field Injection**: Staff creating `/students/999` with extra field `isVerified: true` -> `PERMISSION_DENIED` (`hasOnly` rejects).
7. **ID Poisoning**: Creating `/students/..invalid..id..` or 200-char doc ID -> `PERMISSION_DENIED` (`isValidId` rejects).
8. **Forged `updatedByUid`**: Staff creating `/students/100` with `updatedByUid: 'other_uid'` -> `PERMISSION_DENIED`.
9. **Client-Forged Timestamp**: Creating `/students/100` with `createdAt: '2020-01-01T00:00:00Z'` instead of `request.time` -> `PERMISSION_DENIED`.
10. **Immutable `createdAt` Tampering**: Updating `/students/100` while altering `createdAt` -> `PERMISSION_DENIED`.
11. **Private Draft Cross-Tenant Read**: Teacher A attempting `GET /private_draft_files/5` owned by Teacher B -> `PERMISSION_DENIED`.
12. **Admin-Only Table Tampering by Non-Admin**: Non-admin teacher attempting `CREATE /roles_permissions/1` or `DELETE /users/1` -> `PERMISSION_DENIED`.
