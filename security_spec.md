# Nou AI Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership**: Every document under `/users/{userId}/workspace/{docId}` and `/users/{userId}/chats/{chatId}` can only be read or written by the authenticated user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. **No Shadow Fields**: Both `WorkspaceKeyring` and `SyncedChat` enforce strict `keys().hasAll(...) && keys().hasOnly(...)` on write and `affectedKeys().hasOnly(...)` on update.
3. **Immutable Identity & Creation Timestamps**: `ownerUid`, `id` (on chats), and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create & update.
4. **Fixed Keyring Slot**: Only document ID `keyring` may be created/read inside `/users/{userId}/workspace/{docId}`.
5. **Bounded Payloads**: Arrays (`priorityOrder <= 16`, `customInstructions <= 200`, `messages <= 250`), maps (`storedKeys <= 20`, `customEndpoints <= 40`), and ID/title strings have explicit upper size bounds to prevent storage exhaustion.

## 2. Dirty Dozen Security Test Payloads
1. Cross-user read attempt (`uid-A` reads `/users/uid-B/workspace/keyring`) -> `PERMISSION_DENIED`.
2. Unauthenticated write attempt (`request.auth == null`) -> `PERMISSION_DENIED`.
3. Unverified email write attempt (`email_verified == false`) -> `PERMISSION_DENIED`.
4. Owner spoofing (`ownerUid: 'other-uid'` inside `/users/uid-A/workspace/keyring`) -> `PERMISSION_DENIED`.
5. Shadow/ghost field injection (`isAdmin: true`) -> `PERMISSION_DENIED`.
6. Timestamp tampering (`createdAt` or `updatedAt != request.time`) -> `PERMISSION_DENIED`.
7. Mutating immutable `ownerUid` or `createdAt` during update -> `PERMISSION_DENIED`.
8. Invalid `docId` inside `/users/{userId}/workspace/{docId}` (e.g., `arbitrary-doc`) -> `PERMISSION_DENIED`.
9. Oversized/invalid path ID (`..` or 1.5KB string) -> `PERMISSION_DENIED`.
10. Invalid `themePreference` enum (`'neon'`) or `thinkingLevel` (`'godmode'`) -> `PERMISSION_DENIED`.
11. Unbounded array (`customInstructions.length > 200` or `messages.length > 250`) -> `PERMISSION_DENIED`.
12. Cross-user `list` query on `/users/uid-B/chats` -> `PERMISSION_DENIED`.
