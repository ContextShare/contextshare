# Component service structure

**First milestone.** [Catalog](index.md) and [delivery order](../plans/minimal-core-roadmap.md).
**Decision: hybrid components (option C).** A capability may run in the app
or as a separate service. Use a separate process for isolation, resource or
availability needs, not just because the code has its own repository.
The [Approval pilot](approval.md) implements the first in-process contract.
Core advertises `decision.wait.v1` on the authenticated inbox endpoint.
Set `PCP_APPROVAL_ENABLED=false` to use local decisions. Recording does
not depend on an Approval service. [Stats](stats.md) and Conditional Rules use pinned libraries with their
own Jenkins builds. The browser uses [component preferences](index.md) to
expose the enabled tools in one dropdown.

## Core notifications

**Decision:** notifications belong in core. Email is the default external channel
for subscribed alerts. SMTP support will ship with core, but configuring a mail service
is optional and belongs to each user. Bark is an optional push provider in
core. Adding a Bark device does not disable email.

**Today:** `src/lib/notification-dispatch.ts` delivers through Bark. The
account email from sign-in is nullable. An email address on file does not
establish verification or mail delivery. The bell and email dispatch are planned.

### Web notification bell

Give notifications a dedicated bell icon in the web navigation. It opens the
signed-in user's event inbox. Show one entry per subscribed event, even when
the same event also triggers email and multiple Bark pushes. For example,
selecting a pending decision opens its Approval question. Reading the alert
does not answer the question.

Keep preferences in **Settings > Notifications**. Users choose which events
appear in the inbox and which also go to email or individual Bark devices.
The bell works without either external channel. Delivery attempts belong in
delivery history, not as separate inbox entries. Recheck access before showing
event details or opening the linked task, session or question.

### User-configured SMTP

In **Settings > Notifications > Email**, offer common SMTP service presets
alongside **Custom SMTP**. A preset fills in connection defaults, not account
credentials. No administrator setup or separate component is required to use
an allowed provider.

1. Choose the service, review the host, port and TLS mode, and enter the
   username, app password or provider credential, and sender address. Default
   the recipient to the user's verified account email. Offer verification if
   the address is missing or unverified.
2. Send a rate-limited test to the user's own address. Show connection,
   authentication and delivery errors without exposing credentials. Let the
   user enable, edit, retest, disable or remove their service and choose events.
3. Scope settings and delivery to the signed-in owner. Encrypt stored secrets,
   never return them in settings or logs, and discard them on removal. Require
   authenticated TLS with certificate validation. Restrict outbound destinations
   and ports; private relays require explicit operator approval. Do not provide
   a general-purpose mail relay.

| Enabled external destinations | Behavior for a subscribed alert |
| --- | --- |
| Email only | Send through that user's SMTP service. No phone or chat bridge needed. |
| Email and Bark | Notify each subscribed destination independently. |
| Bark only | Send to subscribed Bark devices without requiring SMTP. |
| Neither | Keep the alert in PCP and show that external delivery is not configured. Never block sign-in, recording or local decisions. |

### Delivery and verification

- Core owns event preferences, recipient authorization, queueing, retry and
  history. A component emits one event, not a separate request per provider.
  Recheck visibility before dispatch. Send minimal text with a link requiring
  sign-in, never a transcript, credential or approval action.
- Deliver to a verified account address by default. Surface missing verification,
  unavailable transport and permanent failures in PCP. Offer a test email.
  Keep alerts visible in the app when no external route works. Never report
  a queued event as delivered or provider acceptance as proof the user read it.
- Preserve existing subscriptions and opt-outs. Each Bark device keeps its own
  nickname and event choices. Group attempts under one event, deduplicate per
  destination and retry failures independently. Do not resend successful email
  when a Bark device fails, or block recording while waiting on a provider.

**Release check:** test a preset and a custom service against controlled
mailboxes. Verify that two users cannot access or send through each other's
configuration. Verify one bell entry with no external channels and still only
one after email and two Bark deliveries. Change preferences in Settings and
check the next event. Exercise all four destination combinations with external chat bridges off,
an unverified address, invalid credentials, transport outage and recovery,
revoked access and a retry with two Bark devices. Confirm no duplicate
deliveries or silent loss.

## Messaging versus notifications

**Build Messaging in `contextshare`.** It shares core's identity and access
checks and needs no separate repository, service or Jenkins job. Attribute
replies and reactions to authorized participants in the conversation.

[External chat bridges](../broker.md) are optional. For example, someone asks
a question in QQ, AstrBot forwards it through the broker to OpenClaw, and the
answer returns to the same conversation. The bridge handles channel routing.

**Planned group support:** keep the following in core. Approval does not
depend on this work.

- Model each group's tenant, owner, members and roles. Map external users,
  agents and group chats through preconfigured channel adapters. Scope each
  mapping to its tenant and adapter so matching channel IDs cannot link tenants.
- Let an authorized group owner issue a short-lived, single-use code to bind
  a verified account to a specific chat, group and role. Reject expired,
  replayed or mismatched codes. Audit role changes and revocations.
- Require an explicit, revocable grant for future cross-account context sharing.
  Check access for each read. Joining a group never grants transcript access,
  a session writer lease or authority to answer an Approval question.

By contrast, when an agent needs a decision, [Approval](approval.md) owns the
question and response, core Notifications alerts the developer, and the local
agent plugin returns the decision to the waiting session. No chat bridge is
needed. A reply or reaction is not an approval. A bridge outage must leave
in-app conversations, session sync and notifications intact.

## Ownership and boundaries

1. Keep tasks, projects, session bindings, transcripts, permissions, published
   context and the audit trail in core. Core runs with PostgreSQL. Do not require
   a service registry, a message broker, an embedding model or a component SDK
   to record a session.
2. Give each separately maintained component an independent repository, release, test suite
   and owner for its data. Stats can ship a read-only view. Agent adapters
   stay in core as separately installable plugins. Optional workers own their
   queues and migrations. No direct writes to core
   tables, production database credentials or implicit access to all transcripts.
3. Publish a versioned capability description: component ID, contract version,
   required scopes, supported core versions, health check and disabled behavior.
   An unsupported version disables that integration with a visible reason.
4. Read through scoped APIs. Recheck the caller, task, session, device and
   visibility at use time. Reference opaque IDs; never put transcript text,
   secrets or raw prompts in broad event streams. A service credential cannot
   act as a human or a session writer.

## First vertical test: Approval

The local adapter declares `decision.wait.v1`. Core verifies the binding and
the component accepts a question scoped to that run. The web UI checks human
access, records an answer and exposes it only to the bound waiter. The waiter
acknowledges consumption. Test the [full lifecycle](approval.md) with a fake
adapter before integrating a live one. Disable Approval mid-request: the agent
can still ask locally, and recording and context delivery keep working.

For changes that require asynchronous delivery, commit an event ID, type,
contract version, subject reference, revision and timestamp with the source
change. Deliver at least once, deduplicate by consumer and event ID, use bounded
retries and expose failed deliveries. Bound retention when nobody subscribes.
Do not require an event bus for synchronous reads.

## Repository and release checklist

- Prepare the [component repositories](index.md) from the core checkout with
  `node scripts/component-repos.mjs`. This prints the plan without writing.
  An authorized operator can set `GH_TOKEN` locally and run the same command
  with `--apply`. New repositories start private with a README. Never change
  existing visibility or publish historical data as part of provisioning.
- Keep implementations in their current paths until parity is demonstrated.
  For each move, pin the source revision, inventory stored IDs, mounts and
  secrets, preserve relevant Git history and document one authoritative writer.
- Use [Jenkins Pipeline from SCM](../deployment-jenkins.md) per deployable
  repository with its own webhook, tests, build identity and restricted
  credentials. Check push cause and exact SHA. Package-only components publish
  artifacts; consumers pin versions. Never deploy all services on a library push.
- Test a fresh core-only install, a restored full install, the supported previous
  component version and a disconnected component. Compare IDs, counts, hashes,
  permissions and delivery receipts. Preserve existing deployments by default.
- Switch one reader or consumer at a time. For rollback, stop the new consumer,
  reconcile acknowledged writes by ID, restore the previous pinned artifact and
  routing, then replay safely. Keep old storage and recovery evidence until sign-off.
