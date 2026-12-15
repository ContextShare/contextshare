# Component service structure

**First milestone.** [Catalog](index.md) and [delivery order](../plans/minimal-core-roadmap.md).
This is the proposed contract, not an API already available on the server.

## Ownership and boundaries

1. Keep tasks, projects, session bindings, transcripts, permissions, published
   context and the audit trail in core. Core runs with PostgreSQL. Do not require
   a service registry, a message broker, an embedding model or a component SDK
   to record a session.
2. Give each optional component an independent repository, release, test suite
   and owner for its data. Stats can ship a read-only view; adapters ship local
   packages. Workers own their queues and migrations. No direct writes to core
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

- Prepare the repositories from the core checkout with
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
