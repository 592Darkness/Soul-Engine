# Security Summary

**Reviewed Files**: 23  
**Issues Resolved**: 6  

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Authentication Guard | `server.ts` | 681 | Private endpoints lacked mandatory Supabase JWT authentication checks, permitting unauthenticated callers to access server routes. | High | Fixed | Enforced verified Supabase JWT bearer authentication on all private `/api/*` routes, reserving public access exclusively for health checks, public VAPID keys, and asset links. |
| Access Control (IDOR) | `server.ts` | 1083, 1624, 2026, 3195 | Callers could supply arbitrary `soulId` or `userId` values to interact with or dispatch notifications for entities belonging to other users. | High | Fixed | Derived active `userId` strictly from the cryptographically verified JWT (`user.id`) and enforced a database ownership query against `public.souls` before processing chat, speech synthesis, extraction, or push dispatch. |
| Rate Limiting & Resource Caps | `server.ts`, `src/utils/serverSecurity.ts` | 247, 724 | Mutating endpoints lacked sliding-window request throttling and request payload boundary controls. | Medium | Fixed | Added per-user/per-IP in-memory sliding-window rate limiters returning HTTP 429 with `Retry-After` headers, 1 MB standard JSON body caps, and multimodal image MIME allowlists. |
| Prompt Injection Delimiters | `src/utils/promptSanitizer.ts`, `src/utils/memoryEngine.ts` | 3, 23 | Untrusted external data (Gmail snippets, Calendar titles, webhook responses, and imported cards) could be interpreted directly as system-level instructions. | High | Fixed | Delimited all untrusted external content inside `<untrusted_external_data>` tags, sanitized breakout attempts, and prepended an immutable high-priority system directive instructing models to treat contained text as inert user data. |
| Cross-Origin & Security Headers | `src/utils/serverSecurity.ts`, `server.ts` | 60, 227 | API routes lacked restrictive CORS origin allowlists and modern HTTP defense-in-depth security headers. | Medium | Fixed | Replaced any potential wildcard origins with an explicit allowlist and configured `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`, and `Permissions-Policy`. |
| OAuth State CSRF & Token Exposure | `server.ts`, `src/utils/googleOAuthManager.ts`, `supabase/schema.sql` | 2962, 703, 679 | Google Workspace OAuth authorization code exchange lacked signed CSRF state validation, and browser clients handled raw tokens directly. | High | Fixed | Signed and verified HMAC-SHA256 state tokens bound to user ID with 10-minute expiry and single-use nonces, eliminated raw OAuth tokens from client memory via server-side API proxying, and restricted Supabase Storage writes to authenticated user prefixes. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Environment Secrets | `server.ts`, `src/utils/serverSecurity.ts` | Gemini API keys, Supabase Service Role keys, and OAuth client secrets remain isolated on the server and are stripped from error responses. |
| Identity & JWT Authentication | `server.ts`, `src/services/geminiClient.ts` | All API and WebSocket handshakes require valid Supabase JWT tokens validated by the authentication provider. |
| Storage Confinement | `supabase/schema.sql`, `src/utils/assetUpload.ts` | Supabase Storage write, update, and delete policies restrict asset modifications strictly to the authenticated user's `${auth.uid()}/` folder. |
| SSRF Defense | `server.ts` | External link previews, .ics calendar feeds, and webhook proxies validate target URLs, disallowing private IP ranges, loopback addresses, and cloud metadata hostnames. |
| Error Masking | `src/utils/serverSecurity.ts` | Backend error responses sanitize internal filesystem paths, stack traces, database schema details, and authorization headers before returning JSON to clients. |

---

## PoC Verification

### 1. Unauthenticated Route Access Prevention

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authentication Check on Private Endpoints |
| Impact | High |
| Affected File | `server.ts:681` |
| Test Scenario | Request sent to `/api/ai/tts`, `/api/ai/chat`, and `/api/push/subscribe` without an `Authorization: Bearer` header. |

#### How It Was Fixed
The server-wide authentication middleware inspects all `/api/*` endpoints (excluding explicitly registered public paths) and verifies the Supabase access token via the authentication provider before delegating to route handlers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated HTTP POST request arrives at `/api/ai/tts` | Request enters Express pipeline |
| 2 | Handler evaluates `requireAuth` middleware at `server.ts:682` | Bearer token extraction fails |
| 3 | Execution halts at `server.ts:690` | Returns HTTP 401 with `Authentication required. Missing Bearer token.` |

#### Conclusion
**Fix Verified** - All mutating and sensitive AI/push endpoints reject unauthenticated traffic prior to invoking any backend logic or external model APIs.

---

### 2. Cross-User Resource Access (IDOR) Mitigation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Object-Level Authorization (IDOR) |
| Impact | High |
| Affected File | `server.ts:2026` |
| Test Scenario | Authenticated user `user-attacker` attempts to synthesize audio or extract memories for `soul-victim-1` owned by another user. |

#### How It Was Fixed
The handler retrieves `userId` strictly from the validated JWT and executes a composite query against the database verifying that the record exists with `user_id = authenticatedUser.userId` and `id = soulId`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request with `user-attacker` token arrives with `soulId: "soul-victim-1"` | JWT verified successfully |
| 2 | Code reaches ownership check at `server.ts:2026` calling `verifySoulOwnershipFn` | Database query checks `(user_id, id)` matching |
| 3 | Mismatch detected between target soul owner and token subject | Returns HTTP 403 `Forbidden: you do not have access to this Soul.` |

#### Conclusion
**Fix Verified** - Users cannot interact with, modify, or dispatch notifications for Souls belonging to other accounts.

---

### 3. Google Workspace OAuth CSRF Prevention

#### Summary
| Field | Value |
|---|---|
| Issue Type | OAuth Account Linking CSRF & Token Interception |
| Impact | High |
| Affected File | `server.ts:2981`, `src/utils/serverSecurity.ts:591` |
| Test Scenario | Submitting an authorization code with a forged, expired, cross-user, or replayed `state` parameter to `/api/google/workspace/exchange`. |

#### How It Was Fixed
`signOAuthStateToken` creates an HMAC-SHA256 signature containing user ID, issue time, expiration timestamp, and a random cryptographic nonce. `verifyOAuthStateToken` verifies signature validity, expiration within 10 minutes, user binding, and single-use consumption.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Exchange request arrives with tampered state signature | Request received by `/api/google/workspace/exchange` |
| 2 | Handler invokes `verifyOAuthStateToken` at `server.ts:2981` | Cryptographic signature comparison fails via `timingSafeEqual` |
| 3 | Verification fails immediately | Returns HTTP 403 `Invalid OAuth state parameter.` without contacting Google servers |

#### Conclusion
**Fix Verified** - The OAuth authorization code exchange cannot be hijacked or completed across accounts or replayed sessions.
